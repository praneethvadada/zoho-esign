import { Router } from 'express';
import mammoth from 'mammoth';
import { z } from 'zod';
import { query, withTransaction } from '../../db/pool.js';
import { idParam, validate } from '../../middleware/validate.middleware.js';
import { audit, diff } from '../../services/audit.service.js';
import { sha256 } from '../../services/crypto.service.js';
import * as storage from '../../services/storage.service.js';
import { getSettings } from '../../services/settings.service.js';
import { badRequest, conflict, notFound, unprocessable } from '../../utils/errors.js';
import { findRow, first, insert, likePattern, updateRow } from '../../utils/sql.js';
import { requireHr, self } from './access.js';
import { CONDITIONS, PLACEHOLDERS, compose, placeholdersIn } from './compose.js';
import * as docs from './documents.service.js';
import { requireFeature } from './features.js';
import { claimFile, readStored, sendBuffer } from './files.js';
import { renderDocument } from './pdf.js';
import { email, id, optDate, optId, optInt, optText, paging, text } from './schemas.js';

export const hrDocumentsRouter = Router();

export const signingSchema = z.object({
  required: z.boolean(), parties: z.array(z.enum(['employee', 'company'])).max(2), order: z.enum(['sequential', 'parallel']).default('sequential'),
  /** Empty = the signing engine's default. */
  verification: z.enum(['', 'NONE', 'EMAIL', 'SMS']).default(''), method: z.enum(['STANDARD', 'AADHAAR']).default('STANDARD'),
  extra: z.array(z.object({ name: text(150), email, action_type: z.enum(['VIEW']) })).max(10).default([]), expiry_days: optInt(1, 365), reminder_days: optInt(1, 30),
}).refine((s) => !s.required || s.parties.length, { path: ['parties'], message: 'Choose who signs' });

const pdf = 'application/pdf';
const byId = validate(idParam, 'params');

// --- The employee's own finished documents -----------------------------------------------
hrDocumentsRouter.get('/mine', self, requireFeature('employee_documents'), async (req, res) => {
  const rows = await query(
    `SELECT g.id, g.title, t.name AS type, g.finalised_at, g.expires_on, g.manual_file_id IS NOT NULL AS manually_signed, d.signed_file_path IS NOT NULL AS e_signed FROM generated_documents g
       JOIN document_types t ON t.id = g.type_id LEFT JOIN documents d ON d.id = g.document_id WHERE g.employee_id = ? AND g.status = 'final' ORDER BY g.finalised_at DESC`, [req.employee.id]);
  res.json({ data: rows.map((r) => ({ ...r, manually_signed: Boolean(r.manually_signed), e_signed: Boolean(r.e_signed) })) });
});

/** Send a document's PDF: the signed copy once it exists. */
async function sendPdf(req, res, g) {
  if (g.signed_file_path) {
    const { signed_file_sha256: hash } = await findRow('documents', g.document_id);
    const buffer = await storage.readBuffer(g.signed_file_path);
    if (sha256(buffer) !== hash) throw notFound('This file failed its integrity check. Contact an administrator.');
    return sendBuffer(res, { buffer, name: `${g.title} - signed.pdf`, mime: pdf, inline: req.query.disposition === 'inline' });
  }
  return sendBuffer(res, { buffer: await docs.pdfOf(g), name: `${g.title}.pdf`, mime: pdf, inline: req.query.disposition === 'inline' });
}
hrDocumentsRouter.get('/mine/:id/pdf', self, requireFeature('employee_documents'), byId, async (req, res) => {
  const g = await docs.getGenerated(req.params.id);
  if (Number(g.employee_id) !== Number(req.employee.id) || g.status !== 'final') throw notFound('Document not found');
  await sendPdf(req, res, g);
});

hrDocumentsRouter.use(requireHr);

// --- Types, templates, clauses ----------------------------------------------------------------
hrDocumentsRouter.get('/library', async (_req, res) => {
  const [types, templates, clauses] = await Promise.all([
    query('SELECT * FROM document_types ORDER BY stage, name'), query('SELECT t.*, y.name AS type_name FROM document_templates t JOIN document_types y ON y.id = t.type_id ORDER BY t.is_archived, t.name'), query('SELECT * FROM document_clauses ORDER BY is_archived, category, title'),
  ]);
  res.json({ data: { types, templates, clauses, conditions: CONDITIONS, placeholders: PLACEHOLDERS } });
});

const codeFrom = (name) => `${name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40)}_${Date.now().toString(36).toUpperCase()}`;
const categories = z.array(id).nullish().transform((v) => (v?.length ? v : null));

const LIBRARY = {
  types: { table: 'document_types', schema: z.object({ name: text(150), stage: z.enum(['entry', 'change', 'exit']), category_ids: categories, signing: signingSchema, is_archived: z.boolean().default(false) }) },
  clauses: {
    table: 'document_clauses', versions: 'document_clause_versions', versionKey: 'clause_id',
    schema: z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{2,60}$/, 'Use letters, digits, - and _').optional(), title: text(200), category: text(80), body: text(20_000), is_mandatory: z.boolean().default(true), condition_key: z.enum(Object.keys(CONDITIONS)).default('always'), is_archived: z.boolean().default(false) }),
  },
  templates: {
    table: 'document_templates', versions: 'document_template_versions', versionKey: 'template_id',
    schema: z.object({
      name: text(200), type_id: id, category_ids: categories, format: z.enum(['text', 'pdf']).default('text'), body: optText(200_000), file_id: optId, clause_ids: z.array(id).max(100).default([]),
      required_fields: z.array(z.enum(PLACEHOLDERS)).default([]), validity_days: optInt(1, 3650), is_archived: z.boolean().default(false),
    }).refine((t) => (t.format === 'text' ? t.body : t.file_id), { path: ['body'], message: 'Write the document text, or upload a PDF' }),
  },
};
const libParam = validate(z.object({ kind: z.enum(Object.keys(LIBRARY)), id: z.coerce.number().int().positive().optional() }), 'params');

async function checkText(kind, row) {
  if (kind === 'types') return;
  const unknown = placeholdersIn(row.body).filter((p) => !PLACEHOLDERS.includes(p) && p !== 'clauses');
  if (unknown.length) throw unprocessable(`Unknown placeholder: ${unknown.map((u) => `{{${u}}}`).join(', ')}`, [{ path: 'body', message: 'Use the placeholders listed' }]);
  const badCondition = [...String(row.body ?? '').matchAll(/\{\{#if !?([a-z_]+)\}\}/g)].map((m) => m[1]).filter((c) => !CONDITIONS[c]);
  if (badCondition.length) throw unprocessable(`Unknown condition: ${badCondition.join(', ')}`, [{ path: 'body', message: 'Use the conditions listed' }]);
  if (kind === 'templates' && row.clause_ids.length) {
    const found = await query('SELECT id FROM document_clauses WHERE id IN (?)', [row.clause_ids]);
    if (found.length !== new Set(row.clause_ids).size) throw badRequest('A selected clause does not exist');
  }
}

async function checkPdf(req, row) {
  if (!row.file_id) return;
  await claimFile(req, row.file_id, 'template');
  if ((await findRow('files', row.file_id)).mime_type !== pdf) throw badRequest('Upload a PDF, or import the Word file as text');
}

hrDocumentsRouter.post('/library/:kind', libParam, async (req, res) => {
  const { table, schema, versions, versionKey } = LIBRARY[req.params.kind];
  const row = schema.parse(req.body);
  await checkText(req.params.kind, row);
  await checkPdf(req, row);
  row.code ??= codeFrom(row.name ?? row.title);
  if (await first(`SELECT id FROM ${table} WHERE code = ?`, [row.code])) throw conflict('That code is already used', [{ path: 'code', message: 'Already used' }]);
  const newId = await withTransaction(async (conn) => {
    const created = await insert(table, row, conn);
    if (versions) await insert(versions, { [versionKey]: created, version: 1, content: row, created_by: req.user.id }, conn);
    await audit(req, { action: 'library.created', entity: table, id: created, after: { name: row.name ?? row.title } }, conn);
    return created;
  });
  res.status(201).json({ data: await findRow(table, newId) });
});
hrDocumentsRouter.put('/library/:kind/:id', libParam, async (req, res) => {
  const { table, schema, versions, versionKey } = LIBRARY[req.params.kind];
  const row = schema.parse(req.body);
  await checkText(req.params.kind, row);
  delete row.code; // codes stay fixed once created
  await withTransaction(async (conn) => {
    const before = await findRow(table, req.params.id, conn, { lock: true });
    if (!before) throw notFound();
    if (Number(row.file_id) !== Number(before.file_id)) await checkPdf(req, row);
    const normal = Object.fromEntries(Object.entries(before).map(([k, v]) => [k, ['is_archived', 'is_mandatory'].includes(k) ? Boolean(v) : v]));
    const changes = diff(normal, row);
    if (!changes) return;
    const version = versions ? before.version + 1 : undefined;
    await updateRow(table, before.id, { ...row, version }, conn);
    if (versions) await insert(versions, { [versionKey]: before.id, version, content: row, created_by: req.user.id }, conn);
    await audit(req, { action: 'library.updated', entity: table, id: before.id, before: { version: before.version, fields: Object.keys(changes.before) }, after: { version, name: row.name ?? row.title } }, conn);
  });
  res.json({ data: await findRow(table, req.params.id) });
});
hrDocumentsRouter.get('/library/:kind/:id/versions', libParam, async (req, res) => {
  const { versions, versionKey } = LIBRARY[req.params.kind];
  if (!versions) return res.json({ data: [] });
  return res.json({ data: await query(`SELECT v.version, v.content, v.created_at, u.name AS author FROM ${versions} v LEFT JOIN users u ON u.id = v.created_by WHERE v.${versionKey} = ? ORDER BY v.version DESC`, [req.params.id]) });
});

/** Turn a Word file into editable template text. */
hrDocumentsRouter.post('/library-tools/import-docx', validate(z.object({ file_id: id })), async (req, res) => {
  await claimFile(req, req.body.file_id, 'template');
  const { file, buffer } = await readStored(req.body.file_id);
  if (!file.file_name.toLowerCase().endsWith('.docx')) throw badRequest('Choose a .docx file');
  const { value: html } = await mammoth.convertToHtml({ buffer });
  const body = html
    .replace(/<h1[^>]*>/g, '\n# ').replace(/<h[2-6][^>]*>/g, '\n## ').replace(/<li[^>]*>/g, '\n- ').replace(/<\/?(strong|b)>/g, '**').replace(/<br\s*\/?>/g, '\n').replace(/<\/(p|h\d|tr)>/g, '\n\n').replace(/<\/td>/g, '  ')
    .replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\*\*\*\*/g, '').replace(/\n{3,}/g, '\n\n').trim();
  res.json({ data: { body, note: 'Tables, images and exact formatting are not kept. To keep a layout exactly, upload it as a PDF template.' } });
});

/** Preview a template with sample details. */
hrDocumentsRouter.post('/library-tools/preview', validate(z.object({ body: text(200_000), clause_ids: z.array(id).default([]), flags: z.array(z.enum(Object.keys(CONDITIONS))).default(['stipend', 'intern', 'fixed_term']) })), async (req, res) => {
  const company = await getSettings('company');
  const values = Object.fromEntries(PLACEHOLDERS.map((p) => [p, `[${p.replace(/_/g, ' ')}]`]));
  const { body } = compose({ body: req.body.body }, await docs.clausesOf(req.body), { values: { ...values, company_name: company.name }, flags: Object.fromEntries(req.body.flags.map((f) => [f, true])) });
  const { buffer } = await renderDocument({ company, title: 'Preview', body, signers: { employee: { name: '[employee name]' }, company: { name: company.signatory_name || '[signatory]', designation: company.signatory_designation } } });
  sendBuffer(res, { buffer, name: 'preview.pdf', mime: pdf, inline: true });
});

// --- Generated documents ---------------------------------------------------------------------------
hrDocumentsRouter.get('/', validate(z.object({ ...paging, employee_id: optId, status: z.enum(['draft', 'approved', 'signing', 'final', 'void']).optional().or(z.literal('')), stage: z.enum(['entry', 'change', 'exit']).optional().or(z.literal('')), search: optText(100) }), 'query'), async (req, res) => {
  const { page, pageSize, employee_id: employeeId, status, stage, search } = req.validatedQuery;
  const where = ['1 = 1'];
  const args = [];
  if (employeeId) where.push('g.employee_id = ?') && args.push(employeeId);
  if (status) where.push('g.status = ?') && args.push(status);
  if (stage) where.push('t.stage = ?') && args.push(stage);
  if (search) where.push('g.title LIKE ?') && args.push(likePattern(search));
  const from = 'FROM generated_documents g JOIN document_types t ON t.id = g.type_id JOIN employees e ON e.id = g.employee_id LEFT JOIN documents d ON d.id = g.document_id';
  const [{ total }] = await query(`SELECT COUNT(*) AS total ${from} WHERE ${where.join(' AND ')}`, args);
  const rows = await query(`SELECT g.id, g.title, g.status, g.version, g.employee_id, g.document_id, g.expires_on, g.created_at, g.finalised_at, g.manual_file_id, t.name AS type_name, t.stage, e.full_name AS employee_name, d.document_status ${from} WHERE ${where.join(' AND ')} ORDER BY g.id DESC LIMIT ? OFFSET ?`, [...args, pageSize, (page - 1) * pageSize]);
  res.json({ data: rows, total: Number(total) });
});

hrDocumentsRouter.post('/', validate(z.object({
  employee_id: id, type_id: id, template_id: optId, values: z.preprocess((v) => v ?? {}, z.partialRecord(z.enum(PLACEHOLDERS), z.string().trim().max(5000))), flags: z.object({ nda: z.boolean().optional(), assets: z.boolean().optional() }).default({}),
  optional_clause_ids: z.array(id).optional(), signing: signingSchema.optional(),
})), async (req, res) => {
  const b = req.body;
  const newId = await withTransaction((conn) => docs.generate({ employeeId: b.employee_id, typeId: b.type_id, templateId: b.template_id, values: b.values, flags: b.flags, optionalClauseIds: b.optional_clause_ids, signing: b.signing }, req, conn));
  res.status(201).json({ data: { id: newId } });
});

hrDocumentsRouter.get('/:id', byId, async (req, res) => {
  const g = await docs.getGenerated(req.params.id);
  const { signed_file_path: signed, certificate_file_path: certificate, ...rest } = g;
  const root = g.root_id ?? g.id;
  const [history, versions, activity] = await Promise.all([
    query('SELECT v.id, v.note, v.created_at, v.pdf_file_id, u.name AS author FROM generated_document_versions v LEFT JOIN users u ON u.id = v.created_by WHERE v.generated_id = ? ORDER BY v.id DESC', [g.id]),
    query('SELECT id, version, status, created_at FROM generated_documents WHERE id = ? OR root_id = ? ORDER BY version DESC', [root, root]),
    query("SELECT action, user_name, reason, created_at FROM audit_logs WHERE entity_type = 'document' AND entity_id = ? ORDER BY id DESC", [g.id]),
  ]);
  res.json({ data: { ...rest, has_signed: Boolean(signed), has_certificate: Boolean(certificate), missing: g.status === 'draft' ? placeholdersIn(g.body) : [], history, versions, activity } });
});
hrDocumentsRouter.put('/:id', byId, validate(z.object({ title: text(255).optional(), body: text(200_000).optional(), signing: signingSchema.optional(), expires_on: optDate })), async (req, res) => {
  await docs.edit(req.params.id, req.body, req);
  res.json({ ok: true });
});
hrDocumentsRouter.get('/:id/pdf', byId, async (req, res) => sendPdf(req, res, await docs.getGenerated(req.params.id)));
hrDocumentsRouter.get('/:id/versions/:versionId/pdf', validate(z.object({ id, versionId: id }), 'params'), async (req, res) => {
  const v = await findRow('generated_document_versions', req.params.versionId);
  if (!v?.pdf_file_id || Number(v.generated_id) !== req.params.id) throw notFound();
  const { file, buffer } = await readStored(v.pdf_file_id);
  sendBuffer(res, { buffer, name: file.file_name, mime: pdf });
});
hrDocumentsRouter.post('/:id/approve', byId, async (req, res) => {
  await docs.approve(req.params.id, req);
  res.json({ ok: true });
});
hrDocumentsRouter.post('/:id/send', byId, validate(z.object({ prepare_only: z.boolean().default(false) })), async (req, res) => res.json({ data: await docs.sendToSign(req.params.id, { prepareOnly: req.body.prepare_only }, req) }));
hrDocumentsRouter.post('/:id/finalise', byId, validate(z.object({ manual_file_id: optId, email: z.boolean().default(false) })), async (req, res) => {
  const g = await docs.getGenerated(req.params.id);
  const manualFileId = await claimFile(req, req.body.manual_file_id, 'signed_copy', g.employee_id);
  res.json({ data: await docs.finalise(req.params.id, { manualFileId, email: req.body.email }, req) });
});
hrDocumentsRouter.post('/:id/email', byId, async (req, res) => res.json({ data: await docs.emailFinal(req.params.id, req) }));
hrDocumentsRouter.post('/:id/revise', byId, async (req, res) => res.status(201).json({ data: { id: await docs.revise(req.params.id, req) } }));
hrDocumentsRouter.post('/:id/void', byId, validate(z.object({ reason: text(1000) })), async (req, res) => {
  await docs.voidDocument(req.params.id, req.body.reason, req);
  res.json({ ok: true });
});
