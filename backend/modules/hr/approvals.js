/**
 * Approval engine shared by leave, expenses, extensions and payroll. The steps
 * (manager, hr, admin) come from Settings › Approval workflows and are frozen
 * when a request is made.
 */
import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../../db/pool.js';
import { idParam, validate } from '../../middleware/validate.middleware.js';
import { audit } from '../../services/audit.service.js';
import { getSettings } from '../../services/settings.service.js';
import { conflict, forbidden, notFound } from '../../utils/errors.js';
import { insert, updateRow } from '../../utils/sql.js';
import { isHr, person, supervisorsOf } from './access.js';
import { featureOff, featureOn } from './features.js';
import { adminUserIds, hrUserIds, notify } from './notify.js';

/** entity type → { label, feature, describe(id), decided(id, status, {req, note}, conn), after?(id, status, req) } */
const handlers = {};
export const registerApproval = (type, handler) => (handlers[type] = handler);

export async function approversFor(step, employeeId) {
  if (step === 'manager') return (await supervisorsOf(employeeId)).map((s) => s.user_id);
  if (step === 'admin') return adminUserIds();
  const hr = await hrUserIds();
  return hr.length ? hr : adminUserIds();
}

async function tellApprovers(type, entityId, step, employeeId) {
  const summary = await handlers[type].describe(entityId);
  await notify({ userIds: await approversFor(step, employeeId), title: `${handlers[type].label} to approve`, message: summary, link: '/approvals', template: 'approval_request' });
}

/** Start an approval inside the caller's transaction. Returns 'approved' when no step is needed. */
export async function startApproval({ type, id, employeeId, req, extraSteps = [] }, conn) {
  const configured = (await getSettings('approvals'))[type] ?? [];
  const hasSupervisor = employeeId ? (await supervisorsOf(employeeId)).length > 0 : false;
  const steps = [...new Set([...configured, ...extraSteps].map((s) => (s === 'manager' && !hasSupervisor ? 'hr' : s)))];
  if (!steps.length) return { status: 'approved', announce: async () => {} };
  await insert('approval_requests', { entity_type: type, entity_id: id, employee_id: employeeId, steps, history: [], step_index: 0 }, conn);
  await audit(req, { action: `${type}.requested`, entity: type, id, employeeId }, conn);
  return { status: 'pending', announce: () => tellApprovers(type, id, steps[0], employeeId) };
}

export async function cancelApproval(type, id, conn) {
  await query("UPDATE approval_requests SET status = 'cancelled' WHERE entity_type = ? AND entity_id = ? AND status = 'pending'", [type, id], conn);
}

function canDecide(req, approval) {
  const step = approval.steps[approval.step_index];
  const own = approval.employee_id && Number(approval.employee_id) === Number(req.employee?.id);
  if (own && req.user.role !== 'admin') return false; // nobody approves their own request
  if (step === 'admin') return req.user.role === 'admin';
  if (isHr(req)) return true; // HR can act for an absent manager
  return step === 'manager' && req.teamIds.includes(Number(approval.employee_id));
}

export async function decide(req, approvalId, { approve, note }) {
  const outcome = await withTransaction(async (conn) => {
    const [approval] = await query('SELECT * FROM approval_requests WHERE id = ? FOR UPDATE', [approvalId], conn);
    if (!approval) throw notFound('Request not found');
    if (!canDecide(req, approval)) throw forbidden('This request is not waiting for you');
    if (approval.status !== 'pending') throw conflict('This request has already been decided');
    const { feature } = handlers[approval.entity_type];
    if (feature && !(await featureOn(feature))) throw featureOff(feature);
    const history = [...approval.history, { step: approval.steps[approval.step_index], by: req.user.name, approve, note: note ?? null, at: new Date().toISOString() }];
    const last = approval.step_index + 1 >= approval.steps.length;
    const status = !approve ? 'rejected' : last ? 'approved' : 'pending';
    await updateRow('approval_requests', approval.id, { history, status, step_index: status === 'pending' ? approval.step_index + 1 : approval.step_index }, conn);
    await audit(req, { action: `${approval.entity_type}.${approve ? 'approved' : 'rejected'}`, entity: approval.entity_type, id: approval.entity_id, employeeId: approval.employee_id, reason: note }, conn);
    if (status !== 'pending') await handlers[approval.entity_type].decided(Number(approval.entity_id), status, { req, note }, conn);
    return { approval, status };
  });
  const { approval, status } = outcome;
  if (status === 'pending') await tellApprovers(approval.entity_type, approval.entity_id, approval.steps[approval.step_index + 1], approval.employee_id);
  else await handlers[approval.entity_type].after?.(Number(approval.entity_id), status, req, note);
  return { status };
}

export const approvalsRouter = Router();
approvalsRouter.use(person);

approvalsRouter.get('/', async (req, res) => {
  const rows = await query(
    `SELECT a.*, e.full_name AS employee_name FROM approval_requests a LEFT JOIN employees e ON e.id = a.employee_id WHERE a.status = 'pending' ORDER BY a.id`,
  );
  const mine = rows.filter((a) => canDecide(req, a));
  res.json({
    data: await Promise.all(mine.map(async (a) => ({
      id: Number(a.id), type: a.entity_type, label: handlers[a.entity_type].label, employee_name: a.employee_name,
      summary: await handlers[a.entity_type].describe(a.entity_id), step: a.steps[a.step_index], history: a.history, created_at: a.created_at,
    }))),
  });
});

approvalsRouter.post('/:id/decide', validate(idParam, 'params'), validate(z.object({ approve: z.boolean(), note: z.string().trim().max(1000).optional() })), async (req, res) => {
  res.json({ data: await decide(req, req.params.id, req.body) });
});
