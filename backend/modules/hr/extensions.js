import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../../db/pool.js';
import { idParam, validate } from '../../middleware/validate.middleware.js';
import { audit } from '../../services/audit.service.js';
import { daysBetween, formatLong, today } from '../../utils/dates.js';
import { badRequest, conflict, notFound } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { findRow, first, insert, updateRow } from '../../utils/sql.js';
import { requireHr } from './access.js';
import { cancelApproval, registerApproval, startApproval } from './approvals.js';
import { addCompensation, compensationSchema } from './compensation.service.js';
import { generate, onDocumentFinal } from './documents.service.js';
import { getEmployee, policyFor, recordTerms } from './employees.service.js';
import { hrUserIds, notify } from './notify.js';
import { date, id, optId, optText, text } from './schemas.js';

const nextStatus = (x) => (x.generated_document_id ? 'pending_document' : 'scheduled');

registerApproval('extension', {
  label: 'Employment extension',
  async describe(extensionId) {
    const x = await first('SELECT x.*, e.full_name FROM employment_extensions x JOIN employees e ON e.id = x.employee_id WHERE x.id = ?', [extensionId]);
    return `${x.full_name}: extend to ${x.new_end_date}${x.compensation ? ' with revised compensation' : ''}. ${x.reason}`;
  },
  async decided(extensionId, status, _ctx, conn) {
    const x = await findRow('employment_extensions', extensionId, conn);
    await updateRow('employment_extensions', extensionId, { status: status === 'approved' ? nextStatus(x) : 'rejected' }, conn);
  },
  after: async (extensionId, status) => (status === 'approved' ? documentReady((await findRow('employment_extensions', extensionId)).generated_document_id).then(() => applyDue()) : undefined),
});

/** Once the extension document is finished (signed, where a signature is needed), the new terms wait for their date. */
async function documentReady(generatedId) {
  if (!generatedId) return;
  await query("UPDATE employment_extensions x JOIN generated_documents g ON g.id = x.generated_document_id SET x.status = 'scheduled' WHERE x.generated_document_id = ? AND x.status = 'pending_document' AND g.status = 'final'", [generatedId]);
}
onDocumentFinal(async (generatedId) => {
  await documentReady(generatedId);
  await applyDue();
});

/** Apply every extension whose document is done and whose date has come. */
export async function applyDue() {
  const due = await query("SELECT id FROM employment_extensions WHERE status = 'scheduled' AND effective_date <= ?", [today()]);
  let applied = 0;
  for (const { id: extensionId } of due) {
    try {
      const x = await withTransaction(async (conn) => {
        const row = await findRow('employment_extensions', extensionId, conn, { lock: true });
        if (row.status !== 'scheduled') return null;
        const e = await findRow('employees', row.employee_id, conn, { lock: true });
        if (e.status === 'exited') {
          await updateRow('employment_extensions', row.id, { status: 'cancelled' }, conn);
          return null;
        }
        const actor = { user: await first('SELECT id, name FROM users WHERE id = ?', [row.created_by], conn) };
        await updateRow('employees', e.id, { end_date: row.new_end_date, working_hours: row.working_hours ?? undefined }, conn);
        if (row.compensation) await addCompensation(e.id, { ...row.compensation, effective_from: row.effective_date, reason: 'Employment extension' }, actor, conn);
        await recordTerms(e.id, { kind: 'extension', effectiveFrom: row.effective_date, reason: row.reason, userId: row.created_by }, conn);
        await updateRow('employment_extensions', row.id, { status: 'applied', applied_at: new Date() }, conn);
        await audit(actor, { action: 'extension.applied', entity: 'extension', id: row.id, employeeId: e.id, before: { end_date: e.end_date }, after: { end_date: row.new_end_date } }, conn);
        return { ...row, user_id: e.user_id };
      });
      if (!x) continue;
      applied++;
      await notify({ userIds: [x.user_id], title: 'Your engagement has been extended', message: `Your new end date is ${formatLong(x.new_end_date)}.`, link: '/my/profile', template: 'extension', vars: { document_name: 'your extension', new_end_date: formatLong(x.new_end_date) }, employeeId: x.employee_id });
    } catch (err) {
      logger.error({ err: err.message, extensionId }, 'Could not apply an extension');
      await notify({ userIds: await hrUserIds(), title: 'An extension could not be applied', message: err.message, link: '/hr/extensions' });
    }
  }
  return applied;
}

export const extensionsRouter = Router();
extensionsRouter.use(requireHr);

extensionsRouter.get('/', validate(z.object({ employee_id: optId }), 'query'), async (req, res) => {
  const { employee_id: employeeId } = req.validatedQuery;
  res.json({ data: await query(`SELECT x.*, e.full_name, e.employee_code, g.status AS document_state, g.title AS document_title FROM employment_extensions x JOIN employees e ON e.id = x.employee_id LEFT JOIN generated_documents g ON g.id = x.generated_document_id ${employeeId ? 'WHERE x.employee_id = ?' : ''} ORDER BY x.id DESC LIMIT 500`, employeeId ? [employeeId] : []) });
});

extensionsRouter.post('/', validate(z.object({
  employee_id: id, new_end_date: date, effective_date: date, compensation: compensationSchema.nullish(), working_hours: z.preprocess((v) => (v === '' ? null : v), z.coerce.number().min(0.5).max(24).nullish()),
  conditions: optText(10_000), reason: text(1000), document_type_id: optId, template_id: optId, extra_clause_ids: z.array(id).max(50).default([]),
})), async (req, res) => {
  const b = req.body;
  const e = await getEmployee(b.employee_id);
  if (e.status === 'exited' || e.status === 'on_notice') throw conflict('This person is leaving or has left');
  if (!(await policyFor(e)).extension_allowed) throw conflict(`${e.category_name} engagements cannot be extended. Change the category's policy first.`);
  if (e.end_date && b.new_end_date <= e.end_date) throw badRequest('The new end date must be after the current one');
  if (b.new_end_date <= b.effective_date) throw badRequest('The new end date must be after the effective date');
  if (await first("SELECT id FROM employment_extensions WHERE employee_id = ? AND status IN ('pending_approval','pending_document','scheduled')", [e.id])) throw conflict('An extension is already in progress for this person');
  const { extensionId, approval, documentId } = await withTransaction(async (conn) => {
    const generated = b.document_type_id
      ? await generate({
          employeeId: e.id, typeId: b.document_type_id, templateId: b.template_id, compensation: b.compensation ?? undefined, extraClauseIds: b.extra_clause_ids, flags: { extension: true },
          values: { previous_end_date: e.end_date, new_end_date: b.new_end_date, effective_date: b.effective_date, extension_reason: b.reason, revised_conditions: b.conditions, working_hours: b.working_hours ? `${b.working_hours} hours per day` : undefined },
        }, req, conn)
      : null;
    const newId = await insert('employment_extensions', { employee_id: e.id, previous_end_date: e.end_date, new_end_date: b.new_end_date, effective_date: b.effective_date, compensation: b.compensation ?? null, working_hours: b.working_hours, conditions: b.conditions, reason: b.reason, generated_document_id: generated, status: 'pending_approval', created_by: req.user.id }, conn);
    const started = await startApproval({ type: 'extension', id: newId, employeeId: e.id, req }, conn);
    if (started.status === 'approved') await updateRow('employment_extensions', newId, { status: generated ? 'pending_document' : 'scheduled' }, conn);
    await audit(req, { action: 'extension.created', entity: 'extension', id: newId, employeeId: e.id, before: { end_date: e.end_date }, after: { end_date: b.new_end_date, days: e.end_date ? daysBetween(e.end_date, b.new_end_date) : null }, reason: b.reason }, conn);
    return { extensionId: newId, approval: started, documentId: generated };
  });
  await approval.announce();
  await applyDue();
  res.status(201).json({ data: { id: extensionId, generated_document_id: documentId, status: (await findRow('employment_extensions', extensionId)).status } });
});

extensionsRouter.post('/:id/cancel', validate(idParam, 'params'), validate(z.object({ reason: text(1000) })), async (req, res) => {
  const x = await findRow('employment_extensions', req.params.id);
  if (!x) throw notFound();
  if (!['pending_approval', 'pending_document', 'scheduled'].includes(x.status)) throw conflict(`This extension is already ${x.status}`);
  const g = x.generated_document_id ? await findRow('generated_documents', x.generated_document_id) : null;
  if (g?.status === 'signing') throw conflict('Recall the signing request first');
  await withTransaction(async (conn) => {
    await updateRow('employment_extensions', x.id, { status: 'cancelled' }, conn);
    if (g && ['draft', 'approved'].includes(g.status)) await updateRow('generated_documents', g.id, { status: 'void' }, conn);
    await cancelApproval('extension', x.id, conn);
    await audit(req, { action: 'extension.cancelled', entity: 'extension', id: x.id, employeeId: x.employee_id, reason: req.body.reason }, conn);
  });
  res.json({ ok: true });
});
