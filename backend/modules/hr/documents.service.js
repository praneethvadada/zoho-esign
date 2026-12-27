import { query, withTransaction } from '../../db/pool.js';
import * as SigningDocument from '../../models/Document.js';
import * as DocumentActivity from '../../models/DocumentActivity.js';
import { audit } from '../../services/audit.service.js';
import { sendTemplate } from '../../services/email.service.js';
import { getSettings } from '../../services/settings.service.js';
import * as storage from '../../services/storage.service.js';
import { addDays, formatLong, today } from '../../utils/dates.js';
import { badRequest, conflict, notFound, unprocessable } from '../../utils/errors.js';
import { findRow, first, insert, updateRow } from '../../utils/sql.js';
import { replaceFields, replaceSigners } from '../documents/documents.service.js';
import { onSigningChange } from '../signing/signingEvents.js';
import { signersPayloadSchema } from '../zoho-sign/zohoSign.validation.js';
import { sendForSignature } from '../zoho-sign/zohoSign.workflow.js';
import { supervisorsOf } from './access.js';
import { compensationOn, listCompensation } from './compensation.service.js';
import { compose, placeholdersIn } from './compose.js';
import { getEmployee, policyFor } from './employees.service.js';
import { featureOff, featureOn } from './features.js';
import { readStored, storeFile } from './files.js';
import { hrUserIds, notify } from './notify.js';
import { renderDocument } from './pdf.js';

const inr = (n) => `₹${Number(n).toLocaleString('en-IN')}`;
const FREQUENCY = { monthly: 'per month', weekly: 'per week', daily: 'per day', hourly: 'per hour', one_time: 'one-time' };
const finalListeners = new Set();
/** Called with a generated document's id when it becomes final (signed, or finished without a signature). */
export const onDocumentFinal = (listener) => finalListeners.add(listener);
const becameFinal = async (id) => {
  for (const listener of finalListeners) await listener(id);
};

/** Everything a template can use, from the records as they are today (or as an extension will make them). */
async function contextFor(e, { values = {}, flags = {}, compensation }) {
  const [company, supervisors, records, assets] = await Promise.all([
    getSettings('company'), supervisorsOf(e.id), listCompensation(e.id),
    query('SELECT a.name, a.asset_tag FROM asset_assignments x JOIN assets a ON a.id = x.asset_id WHERE x.employee_id = ? AND x.returned_on IS NULL', [e.id]),
  ]);
  const comp = compensation ?? compensationOn(records, today() < e.joining_date ? e.joining_date : today());
  const paid = Boolean(comp?.is_applicable);
  const amount = paid ? inr(comp.amount) : '';
  const names = (kind) => supervisors.filter((s) => s.kind === kind).map((s) => s.full_name).join(', ');
  const hours = e.working_hours ?? (await policyFor(e)).working_hours;
  return {
    company,
    flags: {
      stipend: paid && comp.comp_type === 'stipend', salary: paid && comp.comp_type === 'salary', unpaid: !paid, fixed_term: Boolean(values.new_end_date || e.end_date), open_ended: !(values.new_end_date || e.end_date),
      probation: Boolean(e.probation_end_date), intern: Boolean(e.is_intern), employee: !e.is_intern, ...flags,
    },
    values: {
      employee_name: e.full_name, employee_id: e.employee_code, employee_email: e.email, employee_address: e.address, designation: e.designation_name, department: e.department_name, employment_category: e.category_name,
      joining_date: formatLong(e.joining_date), end_date: formatLong(e.end_date), probation_end_date: formatLong(e.probation_end_date), manager_name: names('manager'), team_lead_name: names('team_lead'), work_location: e.branch_name,
      working_hours: `${Number(hours)} hours per day`, salary_amount: paid && comp.comp_type === 'salary' ? amount : '', stipend_amount: paid && comp.comp_type === 'stipend' ? amount : '',
      payment_frequency: paid ? FREQUENCY[comp.frequency] : '', company_name: company.name, company_address: company.address, signatory_name: company.signatory_name, signatory_designation: company.signatory_designation,
      today: formatLong(today()), last_working_date: formatLong(e.exit_date), new_designation: e.designation_name, new_department: e.department_name, asset_list: assets.map((a) => `${a.name} (${a.asset_tag})`).join(', '),
      ...Object.fromEntries(Object.entries(values).filter(([, v]) => v).map(([k, v]) => [k, /_date$/.test(k) && /^\d{4}-\d{2}-\d{2}$/.test(v) ? formatLong(v) : v])),
    },
  };
}

export const appliesTo = (row, categoryId) => !row.category_ids?.length || row.category_ids.map(Number).includes(Number(categoryId));

export async function clausesOf(template, db) {
  const ids = template.clause_ids ?? [];
  if (!ids.length) return [];
  const rows = await query('SELECT * FROM document_clauses WHERE id IN (?) AND is_archived = 0', [ids], db);
  return ids.map((id) => rows.find((r) => Number(r.id) === Number(id))).filter(Boolean);
}

export async function generate({ employeeId, typeId, templateId, values, flags, signing, optionalClauseIds, compensation, extraClauseIds = [] }, req, conn) {
  const e = await getEmployee(employeeId, conn);
  const type = await findRow('document_types', typeId, conn);
  if (!type || type.is_archived) throw badRequest('Choose a document type');
  if (!appliesTo(type, e.category_id)) throw conflict(`${type.name} is not used for ${e.category_name}`);
  if (type.code === 'INTERNSHIP_CERTIFICATE' && !(await featureOn('certificates'))) throw featureOff('certificates');
  const candidates = (await query('SELECT * FROM document_templates WHERE type_id = ? AND is_archived = 0 ORDER BY id', [typeId], conn)).filter((t) => appliesTo(t, e.category_id));
  // Prefer a template made for this category over one that fits everyone.
  const template = templateId ? candidates.find((t) => Number(t.id) === Number(templateId)) : (candidates.find((t) => t.category_ids?.length) ?? candidates[0]);
  if (!template) throw conflict(`There is no ${type.name} template for ${e.category_name}. Add one under Templates.`);
  const { company, flags: allFlags, values: allValues } = await contextFor(e, { values, flags: { ...flags, extension: Boolean(flags?.extension) || type.code.includes('EXTENSION') }, compensation });
  const clauses = await clausesOf({ clause_ids: [...template.clause_ids, ...extraClauseIds.filter((id) => !template.clause_ids.map(Number).includes(id))] }, conn);
  const result = template.format === 'text' ? compose(template, clauses, { values: allValues, flags: allFlags, optionalClauseIds: optionalClauseIds && [...optionalClauseIds, ...extraClauseIds] }) : { body: null, missing: [], clauses: [] };
  const row = {
    employee_id: e.id, type_id: type.id, template_id: template.id, template_version: template.version, title: `${type.name} - ${e.full_name}`, body: result.body, field_values: allValues, clause_versions: result.clauses,
    signing: { ...type.signing, ...signing }, expires_on: template.validity_days ? addDays(today(), template.validity_days) : null, created_by: req.user.id,
  };
  const id = await insert('generated_documents', row, conn);
  await insert('generated_document_versions', { generated_id: id, body: row.body, note: 'Generated', created_by: req.user.id }, conn);
  await audit(req, { action: 'document.generated', entity: 'document', id, employeeId: e.id, after: { type: type.name, template: template.name, template_version: template.version, company: company.name } }, conn);
  return id;
}

export async function getGenerated(id, db) {
  const row = await first(
    `SELECT g.*, t.name AS type_name, t.code AS type_code, t.stage, e.full_name AS employee_name, e.email AS employee_email, d.document_status, d.signed_file_path, d.certificate_file_path, x.id AS extension_id, x.status AS extension_status
       FROM generated_documents g JOIN document_types t ON t.id = g.type_id JOIN employees e ON e.id = g.employee_id
       LEFT JOIN documents d ON d.id = g.document_id LEFT JOIN employment_extensions x ON x.generated_document_id = g.id
      WHERE g.id = ?`, [id], db);
  if (!row) throw notFound('Document not found');
  return row;
}

export async function edit(id, patch, req) {
  await withTransaction(async (conn) => {
    const g = await findRow('generated_documents', id, conn, { lock: true });
    if (!g) throw notFound('Document not found');
    if (!['draft', 'approved'].includes(g.status)) throw conflict(g.status === 'signing' ? 'This document is out for signature. Recall it to make changes.' : 'Finished documents cannot be changed. Create a new version instead.');
    if (patch.body !== undefined && g.body === null) throw conflict('This document uses a fixed PDF, so its text cannot be edited');
    const changed = patch.body !== undefined && patch.body !== g.body;
    await updateRow('generated_documents', id, { ...patch, signing: patch.signing ? { ...g.signing, ...patch.signing, anchors: undefined, pages: undefined } : undefined, status: 'draft', approved_by: null, approved_at: null }, conn);
    if (changed) await insert('generated_document_versions', { generated_id: id, body: patch.body, note: 'Edited', created_by: req.user.id }, conn);
    await audit(req, { action: 'document.edited', entity: 'document', id, employeeId: g.employee_id, before: { status: g.status, title: g.title }, after: { ...patch, body: changed ? 'changed' : undefined } }, conn);
  });
}

async function render(g) {
  if (g.body === null) {
    const template = await findRow('document_templates', g.template_id);
    const { buffer } = await readStored(template.file_id);
    return { buffer, pages: null, anchors: [] };
  }
  const company = await getSettings('company');
  return renderDocument({
    company, title: g.title, body: g.body, reference: `${g.title}  |  Ref ${g.root_id ?? g.id}-v${g.version}`,
    signers: { employee: { name: g.employee_name, designation: g.field_values.designation }, company: { name: company.signatory_name, designation: company.signatory_designation } },
  });
}

/** The finished or approved PDF if there is one, otherwise a fresh preview. */
export async function pdfOf(g) {
  if (g.manual_file_id) return (await readStored(g.manual_file_id)).buffer;
  if (g.pdf_file_id && g.status !== 'draft') return (await readStored(g.pdf_file_id)).buffer;
  return (await render(g)).buffer;
}

/** Fix the exact PDF that will be sent or issued. */
export async function approve(id, req) {
  const g = await getGenerated(id);
  if (g.status !== 'draft') throw conflict('Only drafts can be approved');
  const unfilled = placeholdersIn(g.body);
  if (unfilled.length || /\{\{/.test(g.body ?? '')) throw unprocessable(`Fill in: ${unfilled.join(', ').replace(/_/g, ' ') || 'the remaining {{ }} parts'}`, unfilled.map((k) => ({ path: k, message: 'Missing' })));
  if (g.signing.required && g.body !== null) {
    const missing = g.signing.parties.filter((p) => !g.body.includes(`[[signature:${p}]]`));
    if (missing.length) throw unprocessable(`Add a signature block for: ${missing.join(', ')}, e.g. [[signature:${missing[0]}]]`);
  }
  const pdf = await render(g);
  await withTransaction(async (conn) => {
    const now = await findRow('generated_documents', id, conn, { lock: true });
    if (now.status !== 'draft' || now.body !== g.body) throw conflict('The document changed while it was being approved. Check it and approve again.');
    const file = await storeFile({ buffer: pdf.buffer, name: `${g.title}.pdf`, mime: 'application/pdf', extension: 'pdf', purpose: 'document', employeeId: g.employee_id, userId: req.user.id }, conn);
    await updateRow('generated_documents', id, { status: 'approved', pdf_file_id: file.id, approved_by: req.user.id, approved_at: new Date(), signing: { ...g.signing, anchors: pdf.anchors, pages: pdf.pages } }, conn);
    await insert('generated_document_versions', { generated_id: id, body: g.body, pdf_file_id: file.id, note: 'Approved', created_by: req.user.id }, conn);
    await audit(req, { action: 'document.approved', entity: 'document', id, employeeId: g.employee_id, after: { sha256: file.sha256 } }, conn);
  });
}

function splitPhone(phone) {
  const digits = String(phone ?? '').replace(/\D/g, '');
  return digits.length > 10 ? { recipient_country_code: `+${digits.slice(0, -10)}`, recipient_phone: digits.slice(-10) } : { recipient_country_code: '+91', recipient_phone: digits };
}

/**
 * Hand the approved PDF to the existing signing engine.
 * prepareOnly: stop before sending, so HR can place or move fields in the editor.
 */
export async function sendToSign(id, { prepareOnly = false }, req) {
  if (!(await featureOn('zoho_sign'))) throw featureOff('zoho_sign');
  const g = await getGenerated(id);
  if (!g.signing.required) throw conflict('This document does not need a signature');
  if (g.status !== 'approved') throw conflict('Approve the document before sending it');
  if (g.extension_id && ['pending_approval', 'rejected', 'cancelled'].includes(g.extension_status)) throw conflict('The extension has not been approved');
  const e = await getEmployee(g.employee_id);
  const company = await getSettings('company');
  const s = g.signing;
  const parties = s.parties.map((role) => {
    if (role === 'company') {
      if (!company.signatory_email || !company.signatory_name) throw unprocessable('Set the company signatory in Company settings first');
      return { role, recipient_name: company.signatory_name, recipient_email: company.signatory_email, designation: company.signatory_designation || undefined };
    }
    return { role, recipient_name: e.full_name, recipient_email: e.email, designation: e.designation_name, ...splitPhone(e.phone) };
  });
  const recipients = [
    ...parties.map((p) => ({ ...p, action_type: 'SIGN', verification_type: p.role === 'company' && s.verification === 'SMS' ? 'EMAIL' : s.verification, signing_method: p.role === 'employee' ? s.method : 'STANDARD' })),
    ...(s.extra ?? []).map((x) => ({ role: 'extra', recipient_name: x.name, recipient_email: x.email, action_type: x.action_type, verification_type: 'EMAIL' })),
  ];
  const parsed = signersPayloadSchema.parse({ is_sequential: s.order === 'sequential', signers: recipients.map((r, i) => ({ ...r, signing_order: i + 1, verification_type: r.verification_type || undefined })) });

  let documentId = g.document_id && ['draft', 'failed'].includes(g.document_status) ? Number(g.document_id) : null;
  if (!documentId) {
    const { buffer } = await readStored(g.pdf_file_id);
    const saved = await storage.save('originals', '.pdf', buffer);
    documentId = await withTransaction(async (conn) => {
      const now = await findRow('generated_documents', id, conn, { lock: true });
      if (now.status !== 'approved' || Number(now.document_id) !== Number(g.document_id)) throw conflict('This document is already being sent');
      const newId = Number(await SigningDocument.create({ document_name: g.title.slice(0, 255), description: null, category: g.type_name, original_file_name: `${g.title}.pdf`.replace(/[\\/:*?"<>|]/g, '_'), original_file_path: saved.key, original_mime_type: 'application/pdf', original_file_size: saved.size, original_file_sha256: saved.sha256, created_by: req.user.id }, conn));
      await DocumentActivity.log({ documentId: newId, type: 'uploaded', description: `Created from "${g.title}"`, actor: { id: req.user.id }, ip: req.ip, metadata: { generated_id: Number(id), sha256: saved.sha256 } }, conn);
      await updateRow('generated_documents', id, { document_id: newId }, conn);
      return newId;
    });
    const document = await SigningDocument.findById(documentId);
    const signers = await replaceSigners({ document, payload: parsed, user: req.user, ip: req.ip });
    const fields = (s.anchors ?? []).flatMap((a) => {
      const party = parties.find((p) => p.role === a.role);
      const signer = party && signers.find((x) => x.recipient_email === party.recipient_email && x.action_type === 'SIGN');
      return signer ? [{ signer_id: Number(signer.id), field_type: 'SIGNATURE', required: true, field_position: { page: a.page, x: Math.round(a.x), y: Math.round(a.y), width: a.width, height: a.height } }] : [];
    });
    if (fields.length) await replaceFields({ document, payload: { pages: s.pages, fields }, user: req.user, ip: req.ip });
  }
  if (prepareOnly) return { document_id: documentId, sent: false };
  await sendForSignature({
    documentId, user: req.user, ip: req.ip,
    settings: { email_subject: `Please sign: ${g.title}`, email_reminders: true, reminder_period: s.reminder_days || 3, expiration_date: s.expiry_days ? addDays(today(), s.expiry_days) : undefined, is_sequential: s.order === 'sequential' },
  });
  await markSigning(documentId);
  await audit(req, { action: 'document.sent_for_signature', entity: 'document', id, employeeId: g.employee_id });
  return { document_id: documentId, sent: true };
}

/** Email the finished PDF to the employee, using the template for its type. */
export async function emailFinal(id, req) {
  const g = await getGenerated(id);
  if (g.status !== 'final') throw conflict('Only finished documents can be emailed');
  const key = g.document_id && g.signed_file_path ? g.signed_file_path : (await findRow('files', g.manual_file_id ?? g.pdf_file_id)).storage_key;
  const specific = { INTERNSHIP_CERTIFICATE: 'internship_completion', EXPERIENCE_CERTIFICATE: 'experience_certificate', RELIEVING_LETTER: 'relieving_letter', OFFER_LETTER: 'offer_letter' }[g.type_code];
  const template = specific ?? (g.type_code.includes('EXTENSION') ? 'extension' : g.type_code.includes('AGREEMENT') ? 'agreement' : 'document_completed');
  const result = await sendTemplate(template, {
    to: g.employee_email, employeeId: g.employee_id, documentId: g.document_id, vars: { name: g.employee_name, document_name: g.title, company_name: g.field_values.company_name },
    attachments: [{ filename: `${g.title}.pdf`, storageKey: key }],
  });
  await audit(req, { action: 'document.emailed', entity: 'document', id, employeeId: g.employee_id, after: { accepted: result.sent } });
  return result;
}

/** Finish a document that needs no electronic signature, or whose signed paper copy was uploaded. */
export async function finalise(id, { manualFileId = null, email = false }, req) {
  const g = await withTransaction(async (conn) => {
    const row = await findRow('generated_documents', id, conn, { lock: true });
    if (!row) throw notFound('Document not found');
    if (row.status !== 'approved') throw conflict('Approve the document first');
    if (row.signing.required && !manualFileId) throw conflict('This document needs a signature. Send it, or upload the signed copy.');
    await updateRow('generated_documents', id, { status: 'final', finalised_at: new Date(), manual_file_id: manualFileId }, conn);
    await audit(req, { action: manualFileId ? 'document.manually_signed' : 'document.issued', entity: 'document', id, employeeId: row.employee_id }, conn);
    return row;
  });
  await becameFinal(id);
  const e = await getEmployee(g.employee_id);
  await notify({ userIds: [e.user_id], title: `${g.title} is available`, message: 'You can view and download it in My documents.', link: '/my-documents' });
  return { emailed: email ? (await emailFinal(id, req)).sent : null };
}

export async function revise(id, req) {
  const g = await getGenerated(id);
  if (!['final', 'void'].includes(g.status)) throw conflict('Edit the current version instead');
  const rootId = g.root_id ?? g.id;
  const { v } = await first('SELECT MAX(version) AS v FROM generated_documents WHERE id = ? OR root_id = ?', [rootId, rootId]);
  const newId = await insert('generated_documents', {
    employee_id: g.employee_id, type_id: g.type_id, template_id: g.template_id, template_version: g.template_version, title: g.title, body: g.body, field_values: g.field_values, clause_versions: g.clause_versions,
    signing: { ...g.signing, anchors: undefined, pages: undefined }, root_id: rootId, version: v + 1, expires_on: g.expires_on, created_by: req.user.id,
  });
  await insert('generated_document_versions', { generated_id: newId, body: g.body, note: `Version ${v + 1}, from version ${g.version}`, created_by: req.user.id });
  await audit(req, { action: 'document.revised', entity: 'document', id: newId, employeeId: g.employee_id, before: { document: Number(g.id), version: g.version }, after: { version: v + 1 } });
  return newId;
}

export async function voidDocument(id, reason, req) {
  const g = await getGenerated(id);
  if (!['draft', 'approved'].includes(g.status)) throw conflict(g.status === 'signing' ? 'Recall the signing request first' : 'Finished documents are kept');
  await updateRow('generated_documents', id, { status: 'void' });
  await audit(req, { action: 'document.voided', entity: 'document', id, employeeId: g.employee_id, before: { status: g.status }, reason });
}

const markSigning = (documentId) => query("UPDATE generated_documents SET status = 'signing' WHERE document_id = ? AND status = 'approved'", [documentId]);

/** Keep the HR document in step with the signing engine. */
export async function followSigning(documentId, status) {
  if (['awaiting_signature', 'partially_signed'].includes(status)) return void (await markSigning(documentId));
  const g = await first('SELECT g.*, e.user_id FROM generated_documents g JOIN employees e ON e.id = g.employee_id WHERE g.document_id = ?', [documentId]);
  if (!g || !['approved', 'signing'].includes(g.status)) return undefined;
  if (status === 'completed') {
    const done = await query("UPDATE generated_documents SET status = 'final', finalised_at = UTC_TIMESTAMP() WHERE id = ? AND status <> 'final'", [g.id]);
    if (!done.affectedRows) return undefined;
    await audit(null, { action: 'document.signed', entity: 'document', id: g.id, employeeId: g.employee_id });
    await becameFinal(Number(g.id));
    await notify({ userIds: [g.user_id], title: `${g.title} is fully signed`, message: 'Your signed copy is in My documents.', link: '/my-documents', template: 'document_completed', vars: { document_name: g.title }, employeeId: g.employee_id });
  } else if (['declined', 'expired', 'recalled'].includes(status) && g.status === 'signing') {
    // Back to approved: HR can edit it or send it again. The signing record keeps what happened.
    await updateRow('generated_documents', g.id, { status: 'approved' });
    await insert('generated_document_versions', { generated_id: g.id, body: g.body, pdf_file_id: g.pdf_file_id, note: `Signing ${status}` });
    await audit(null, { action: `document.signing_${status}`, entity: 'document', id: g.id, employeeId: g.employee_id });
    if (status !== 'recalled') await notify({ userIds: await hrUserIds(), title: `${g.title} was ${status}`, message: 'Open it to edit or send it again.', link: `/hr/documents/${g.id}` });
  }
  return undefined;
}
onSigningChange(followSigning);

/** Scheduler: catch up with any signing change that was missed. */
export async function reconcileSigning() {
  const rows = await query("SELECT g.document_id, d.document_status FROM generated_documents g JOIN documents d ON d.id = g.document_id WHERE (g.status = 'signing' AND d.document_status IN ('completed','declined','expired','recalled')) OR (g.status = 'approved' AND d.document_status IN ('awaiting_signature','partially_signed','completed'))");
  for (const r of rows) await followSigning(r.document_id, r.document_status);
  return rows.length;
}
