import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../../db/pool.js';
import { idParam, validate } from '../../middleware/validate.middleware.js';
import { audit } from '../../services/audit.service.js';
import { today } from '../../utils/dates.js';
import { badRequest, conflict, forbidden, notFound } from '../../utils/errors.js';
import { findRow, first, insert, updateRow } from '../../utils/sql.js';
import { isHr, person, relationTo, requireHr } from './access.js';
import { cancelApproval, registerApproval, startApproval } from './approvals.js';
import { getEmployee } from './employees.service.js';
import { requireFeature } from './features.js';
import { claimFile } from './files.js';
import { notify } from './notify.js';
import { date, money, optId, optText, text } from './schemas.js';

export const EXPENSE_CATEGORIES = ['Travel', 'Food', 'Fuel', 'Internet', 'Accommodation', 'Official purchase', 'Other'];

registerApproval('expense', {
  label: 'Expense claim', feature: 'reimbursements',
  async describe(claimId) {
    const c = await first('SELECT c.*, e.full_name FROM expense_claims c JOIN employees e ON e.id = c.employee_id WHERE c.id = ?', [claimId]);
    return `${c.full_name}: ₹${Number(c.amount).toLocaleString('en-IN')} for ${c.category} on ${c.expense_date}. ${c.description}`;
  },
  decided: (claimId, status, { note }, conn) => updateRow('expense_claims', claimId, { status, decision_note: note }, conn),
  async after(claimId, status, _req, note) {
    const c = await findRow('expense_claims', claimId);
    const e = await getEmployee(c.employee_id);
    await notify({ userIds: [e.user_id], title: `Expense claim ${status}`, message: `Your ${c.category} claim for ₹${Number(c.amount).toLocaleString('en-IN')} was ${status}.${note ? ` ${note}` : ''}`, link: '/my/expenses' });
  },
});

export const expensesRouter = Router();
expensesRouter.use(person, requireFeature('reimbursements'));

expensesRouter.get('/', validate(z.object({ scope: z.enum(['me', 'team', 'all']).default('me'), employee_id: optId, status: optText(20) }), 'query'), async (req, res) => {
  const { scope, status, employee_id: employeeId } = req.validatedQuery;
  if (scope === 'all' && !isHr(req)) throw forbidden();
  const ids = scope === 'me' ? [req.employee?.id ?? 0] : scope === 'team' ? (req.teamIds.length ? req.teamIds : [0]) : null;
  const where = ['1 = 1'];
  const args = [];
  if (ids) where.push('c.employee_id IN (?)') && args.push(ids);
  if (employeeId) where.push('c.employee_id = ?') && args.push(employeeId);
  if (status) where.push('c.status = ?') && args.push(status);
  const rows = await query(`SELECT c.*, e.full_name, f.file_name FROM expense_claims c JOIN employees e ON e.id = c.employee_id LEFT JOIN files f ON f.id = c.file_id WHERE ${where.join(' AND ')} ORDER BY c.id DESC LIMIT 500`, args);
  res.json({ data: rows.map((r) => ({ ...r, amount: Number(r.amount) })), categories: EXPENSE_CATEGORIES });
});

expensesRouter.post('/', validate(z.object({ category: z.enum(EXPENSE_CATEGORIES), expense_date: date, amount: money.refine((n) => n > 0, 'Enter an amount'), description: text(1000), file_id: optId })), async (req, res) => {
  if (!req.employee) throw forbidden('Your account has no employee record');
  if (req.body.expense_date > today()) throw badRequest('The expense date is in the future');
  const { claimId, approval } = await withTransaction(async (conn) => {
    const newId = await insert('expense_claims', { ...req.body, file_id: await claimFile(req, req.body.file_id, 'receipt', req.employee.id, conn), employee_id: req.employee.id }, conn);
    const started = await startApproval({ type: 'expense', id: newId, employeeId: req.employee.id, req }, conn);
    if (started.status === 'approved') await updateRow('expense_claims', newId, { status: 'approved' }, conn);
    return { claimId: newId, approval: started };
  });
  await approval.announce();
  res.status(201).json({ data: { id: claimId, status: approval.status } });
});

expensesRouter.post('/:id/cancel', validate(idParam, 'params'), async (req, res) => {
  const c = await findRow('expense_claims', req.params.id);
  if (!c) throw notFound();
  relationTo(req, c.employee_id, ['self', 'hr']);
  if (c.status !== 'pending') throw conflict(`This claim is already ${c.status}`);
  await updateRow('expense_claims', c.id, { status: 'cancelled' });
  await cancelApproval('expense', c.id);
  await audit(req, { action: 'expense.cancelled', entity: 'expense', id: c.id, employeeId: c.employee_id });
  res.json({ ok: true });
});

/** Pay a claim directly. Otherwise approved claims are added to the next payroll. */
expensesRouter.post('/:id/pay', requireHr, validate(idParam, 'params'), validate(z.object({ paid_on: date, payment_reference: optText(150) })), async (req, res) => {
  const result = await query("UPDATE expense_claims SET status = 'paid', paid_on = ?, payment_reference = ? WHERE id = ? AND status = 'approved'", [req.body.paid_on, req.body.payment_reference ?? null, req.params.id]);
  if (!result.affectedRows) throw conflict('Only approved claims can be paid');
  const c = await findRow('expense_claims', req.params.id);
  await audit(req, { action: 'expense.paid', entity: 'expense', id: c.id, employeeId: c.employee_id, after: req.body });
  res.json({ ok: true });
});
