import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../../db/pool.js';
import { idParam, validate } from '../../middleware/validate.middleware.js';
import { audit } from '../../services/audit.service.js';
import { getSettings } from '../../services/settings.service.js';
import { monthEnd, monthStart, today } from '../../utils/dates.js';
import { badRequest, conflict, notFound } from '../../utils/errors.js';
import { findRow, first, insert, updateRow } from '../../utils/sql.js';
import { requireHr, self } from './access.js';
import { cancelApproval, registerApproval, startApproval } from './approvals.js';
import { calendars } from './attendance.js';
import { listCompensation } from './compensation.service.js';
import { EMPLOYEE_SELECT, getEmployee, policyFor, privateDetails } from './employees.service.js';
import { requireFeature } from './features.js';
import { sendBuffer } from './files.js';
import { notify } from './notify.js';
import { calculatePay } from './payroll.calc.js';
import { renderPayslip } from './pdf.js';
import { date, id, month as monthSchema, optText, text } from './schemas.js';
import { timesheetStatus } from './timesheets.js';

/** Collect everything that affects one person's pay in a month, and calculate it. */
export async function payFor(employee, month, db) {
  const [from, to] = [monthStart(month), monthEnd(month)];
  const [dayType, policy, compensation, attendance, adjustments, claims, pendingLeave, sheets, hours] = await Promise.all([
    calendars([employee], from, to, db), policyFor(employee, db), listCompensation(employee.id, db),
    query('SELECT a.work_date, a.status, a.leave_request_id, t.is_paid FROM attendance_records a LEFT JOIN leave_requests l ON l.id = a.leave_request_id LEFT JOIN leave_types t ON t.id = l.leave_type_id WHERE a.employee_id = ? AND a.work_date BETWEEN ? AND ?', [employee.id, from, to], db),
    query('SELECT * FROM payroll_adjustments WHERE employee_id = ? AND month = ?', [employee.id, month], db),
    query("SELECT * FROM expense_claims WHERE employee_id = ? AND status = 'approved' AND payroll_run_id IS NULL AND expense_date <= ?", [employee.id, to], db),
    first("SELECT COUNT(*) AS n FROM leave_requests WHERE employee_id = ? AND status = 'pending' AND start_date <= ? AND end_date >= ?", [employee.id, to, from], db),
    timesheetStatus(employee, month, db),
    query('SELECT x.timesheet_id, x.work_date, SUM(x.hours) AS hours FROM timesheet_entries x JOIN timesheets t ON t.id = x.timesheet_id WHERE t.employee_id = ? AND x.work_date BETWEEN ? AND ? GROUP BY x.timesheet_id, x.work_date', [employee.id, from, to], db),
  ]);
  // Weeks that began in the previous month still hold hours for this one.
  const earlier = await query("SELECT id, period_start, period_end, status, final_outcome FROM timesheets WHERE employee_id = ? AND period_start < ? AND period_end >= ?", [employee.id, from, from], db);
  const timesheets = [...earlier, ...sheets.periods].map((t) => ({ ...t, hours: Object.fromEntries(hours.filter((h) => Number(h.timesheet_id) === Number(t.id)).map((h) => [h.work_date, Number(h.hours)])) }));
  const result = calculatePay({
    month, employee, compensation, dayType: (d) => dayType(employee.id, d), policy, adjustments, claims, timesheets,
    attendance: Object.fromEntries(attendance.map((a) => [a.work_date, { status: a.status, paidLeave: a.leave_request_id ? Boolean(a.is_paid) || a.status === 'comp_off' : undefined }])),
  });
  if (Number(pendingLeave.n)) result.exceptions.push({ message: `${pendingLeave.n} leave request(s) are undecided`, blocking: true });
  const open = sheets.periods.filter((p) => !p.final_outcome && !['approved', 'upcoming'].includes(p.status)).length;
  const matters = compensation.some((c) => c.is_applicable && (c.timesheet_based || c.frequency === 'hourly' || c.overtime_rate) && c.effective_from <= to && (!c.effective_to || c.effective_to >= from));
  if (open) result.exceptions.push({ message: `${open} timesheet(s) are missing or undecided`, blocking: matters });
  return result;
}

const peopleIn = (month, db) => query(`${EMPLOYEE_SELECT} WHERE e.joining_date <= ? AND (e.exit_date IS NULL OR e.exit_date >= ?) ORDER BY e.full_name`, [monthEnd(month), monthStart(month)], db);

async function calculateRun(run, conn) {
  await query('DELETE FROM payroll_entries WHERE run_id = ?', [run.id], conn);
  for (const e of await peopleIn(run.month, conn)) {
    const p = await payFor(e, run.month, conn);
    await insert('payroll_entries', {
      run_id: run.id, employee_id: e.id, calculation: { days: p.days, lines: p.lines, reimbursements: p.reimbursements }, exceptions: p.exceptions,
      snapshot: { full_name: e.full_name, employee_code: e.employee_code, designation: e.designation_name, department: e.department_name, category: e.category_name, is_intern: Boolean(e.is_intern), joining_date: e.joining_date },
      gross: p.gross, deductions: p.deductions, net: p.net, is_held: p.held,
    }, conn);
  }
}

registerApproval('payroll', {
  label: 'Payroll', feature: 'payroll',
  async describe(runId) {
    const r = await first('SELECT r.month, COUNT(p.id) AS people, SUM(p.net) AS net FROM payroll_runs r LEFT JOIN payroll_entries p ON p.run_id = r.id WHERE r.id = ? GROUP BY r.id', [runId]);
    return `Payroll for ${r.month}: ${r.people} people, ₹${Number(r.net).toLocaleString('en-IN')} in total.`;
  },
  async decided(runId, status, { req }, conn) {
    if (status === 'approved') await finalise(runId, req, conn);
    else await updateRow('payroll_runs', runId, { status: 'draft' }, conn);
  },
  after: async (runId, status) => (status === 'approved' ? announce(runId) : undefined),
});

async function finalise(runId, req, conn) {
  const run = await findRow('payroll_runs', runId, conn);
  await updateRow('payroll_runs', runId, { status: 'finalised', finalised_by: req.user.id, finalised_at: new Date() }, conn);
  await query('INSERT IGNORE INTO attendance_locks (month, locked_by) VALUES (?, ?)', [run.month, req.user.id], conn);
  const entries = await query('SELECT calculation FROM payroll_entries WHERE run_id = ?', [runId], conn);
  const claims = entries.flatMap((e) => e.calculation.lines.map((l) => l.claim_id).filter(Boolean));
  if (claims.length) await query("UPDATE expense_claims SET payroll_run_id = ?, status = 'paid', paid_on = ? WHERE id IN (?)", [runId, today(), claims], conn);
  await audit(req, { action: 'payroll.finalised', entity: 'payroll', id: runId, after: { month: run.month, people: entries.length } }, conn);
}

async function announce(runId) {
  const run = await findRow('payroll_runs', runId);
  const rows = await query('SELECT e.id, e.user_id FROM payroll_entries p JOIN employees e ON e.id = p.employee_id WHERE p.run_id = ? AND p.net > 0 AND p.is_held = 0', [runId]);
  for (const r of rows) await notify({ userIds: [r.user_id], title: `Payslip for ${run.month}`, message: `Your payslip for ${run.month} is ready.`, link: '/my/payslips', template: 'payroll_notification', vars: { month: run.month }, employeeId: r.id });
}

export const payrollRouter = Router();
const monthParam = validate(z.object({ month: monthSchema }), 'params');
const money = (r) => ({ ...r, gross: Number(r.gross), deductions: Number(r.deductions), net: Number(r.net), is_held: Boolean(r.is_held) });

// --- Employees: their own payslips --------------------------------------------------
payrollRouter.get('/me', self, requireFeature('payroll'), async (req, res) => {
  const rows = await query("SELECT p.*, r.month FROM payroll_entries p JOIN payroll_runs r ON r.id = p.run_id WHERE p.employee_id = ? AND r.status = 'finalised' AND p.is_held = 0 AND (p.net <> 0 OR p.gross <> 0) ORDER BY r.month DESC", [req.employee.id]);
  res.json({ data: rows.map(money).map(({ exceptions: _e, ...r }) => r) });
});

async function payslip(res, entry) {
  const { month, status } = await findRow('payroll_runs', entry.run_id);
  if (status !== 'finalised') throw conflict('Payslips are available once payroll is final');
  const e = await getEmployee(entry.employee_id);
  const { bank } = privateDetails(e);
  const buffer = await renderPayslip({ company: await getSettings('company'), month, entry: money(entry), account: bank ? `••••${bank.account_number.slice(-4)}` : null });
  sendBuffer(res, { buffer, name: `Payslip ${month} ${entry.snapshot.full_name}.pdf`, mime: 'application/pdf' });
}
payrollRouter.get('/me/:id/payslip', self, requireFeature('payroll'), validate(idParam, 'params'), async (req, res) => {
  const entry = await findRow('payroll_entries', req.params.id);
  if (!entry || Number(entry.employee_id) !== Number(req.employee.id) || entry.is_held) throw notFound('Payslip not found');
  await payslip(res, entry);
});

// --- HR ---------------------------------------------------------------------------------
payrollRouter.use(requireHr, requireFeature('payroll'));

payrollRouter.get('/', async (_req, res) => {
  const rows = await query('SELECT r.*, COUNT(p.id) AS people, COALESCE(SUM(p.net), 0) AS net, SUM(p.paid_on IS NULL AND p.net > 0) AS unpaid FROM payroll_runs r LEFT JOIN payroll_entries p ON p.run_id = r.id GROUP BY r.id ORDER BY r.month DESC');
  res.json({ data: rows.map((r) => ({ ...r, people: Number(r.people), net: Number(r.net), unpaid: Number(r.unpaid) })) });
});

payrollRouter.get('/:month', monthParam, async (req, res) => {
  const { month } = req.params;
  const run = await first('SELECT * FROM payroll_runs WHERE month = ?', [month]);
  const [entries, adjustments] = await Promise.all([
    run ? query('SELECT * FROM payroll_entries WHERE run_id = ? ORDER BY id', [run.id]) : [],
    query('SELECT a.*, e.full_name FROM payroll_adjustments a JOIN employees e ON e.id = a.employee_id WHERE a.month = ? ORDER BY a.id', [month]),
  ]);
  res.json({ data: { month, run, entries: entries.map(money), adjustments: adjustments.map((a) => ({ ...a, amount: Number(a.amount) })) } });
});

/** Calculate, or recalculate, a draft from the current records. */
payrollRouter.post('/:month/calculate', monthParam, async (req, res) => {
  const { month } = req.params;
  if (month > today().slice(0, 7)) throw badRequest('That month has not started');
  await withTransaction(async (conn) => {
    await query('INSERT IGNORE INTO payroll_runs (month) VALUES (?)', [month], conn);
    const run = await first('SELECT * FROM payroll_runs WHERE month = ? FOR UPDATE', [month], conn);
    if (run.status !== 'draft') throw conflict(run.status === 'finalised' ? 'Payroll for this month is final. Use an adjustment in a later month.' : 'Payroll is waiting for approval');
    await calculateRun(run, conn);
    await audit(req, { action: 'payroll.calculated', entity: 'payroll', id: run.id, after: { month } }, conn);
  });
  res.json({ ok: true });
});

payrollRouter.post('/:month/finalise', monthParam, validate(z.object({ accept_exceptions: z.boolean().default(false), reason: optText(1000) })), async (req, res) => {
  const { month } = req.params;
  if (month >= today().slice(0, 7) && !req.body.accept_exceptions) throw conflict('The month is not over yet. Accept exceptions with a reason to finalise early.');
  const { run, approval } = await withTransaction(async (conn) => {
    const row = await first('SELECT * FROM payroll_runs WHERE month = ? FOR UPDATE', [month], conn);
    if (!row) throw conflict('Calculate payroll first');
    if (row.status !== 'draft') throw conflict(`Payroll is ${row.status === 'finalised' ? 'already final' : 'waiting for approval'}`);
    await calculateRun(row, conn); // always finalise from the records as they are now
    const blocked = (await query('SELECT snapshot, exceptions FROM payroll_entries WHERE run_id = ?', [row.id], conn)).filter((e) => e.exceptions.some((x) => x.blocking));
    if (blocked.length && !(req.body.accept_exceptions && req.body.reason)) throw conflict(`${blocked.length} person(s) have exceptions to resolve: ${blocked.slice(0, 5).map((e) => e.snapshot.full_name).join(', ')}. Fix them, or accept them and give a reason.`);
    await cancelApproval('payroll', row.id, conn);
    await query("DELETE FROM approval_requests WHERE entity_type = 'payroll' AND entity_id = ?", [row.id], conn);
    const started = await startApproval({ type: 'payroll', id: row.id, employeeId: null, req }, conn);
    if (blocked.length) await audit(req, { action: 'payroll.exceptions_accepted', entity: 'payroll', id: row.id, after: { people: blocked.map((e) => e.snapshot.full_name) }, reason: req.body.reason }, conn);
    if (started.status === 'approved') await finalise(row.id, req, conn);
    else await updateRow('payroll_runs', row.id, { status: 'pending_approval' }, conn);
    return { run: row, approval: started };
  });
  await approval.announce();
  if (approval.status === 'approved') await announce(run.id);
  res.json({ data: { status: approval.status === 'approved' ? 'finalised' : 'pending_approval' } });
});

payrollRouter.post('/adjustments', validate(z.object({ employee_id: id, month: monthSchema, label: text(150), amount: z.coerce.number().min(-99_999_999).max(99_999_999).multipleOf(0.01).refine((n) => n !== 0, 'Enter an amount'), reason: text(1000) })), async (req, res) => {
  const e = await getEmployee(req.body.employee_id);
  const run = await first('SELECT status FROM payroll_runs WHERE month = ?', [req.body.month]);
  if (run && run.status !== 'draft') throw conflict(`Payroll for ${req.body.month} is closed. Record the adjustment in the next open month.`);
  const adjustmentId = await insert('payroll_adjustments', { ...req.body, created_by: req.user.id });
  await audit(req, { action: 'payroll.adjusted', entity: 'payroll', id: adjustmentId, employeeId: e.id, after: req.body, reason: req.body.reason });
  res.status(201).json({ data: { id: adjustmentId } });
});
payrollRouter.delete('/adjustments/:id', validate(idParam, 'params'), async (req, res) => {
  const a = await findRow('payroll_adjustments', req.params.id);
  if (!a) throw notFound();
  const run = await first('SELECT status FROM payroll_runs WHERE month = ?', [a.month]);
  if (run && run.status !== 'draft') throw conflict('That payroll is closed');
  await query('DELETE FROM payroll_adjustments WHERE id = ?', [a.id]);
  await audit(req, { action: 'payroll.adjustment_removed', entity: 'payroll', id: a.id, employeeId: a.employee_id, before: a });
  res.json({ ok: true });
});

payrollRouter.post('/entries/:id/pay', validate(idParam, 'params'), validate(z.object({ paid_on: date, payment_reference: optText(150), release_hold: z.boolean().default(false), reason: optText(1000) })), async (req, res) => {
  const entry = await findRow('payroll_entries', req.params.id);
  if (!entry) throw notFound();
  if ((await findRow('payroll_runs', entry.run_id)).status !== 'finalised') throw conflict('Finalise payroll before recording payments');
  if (entry.paid_on) throw conflict('This payment is already recorded');
  if (entry.is_held && !(req.body.release_hold && req.body.reason)) throw conflict('This pay is on hold. Release it and give a reason.');
  await updateRow('payroll_entries', entry.id, { paid_on: req.body.paid_on, payment_reference: req.body.payment_reference, is_held: 0 });
  await audit(req, { action: 'payroll.paid', entity: 'payroll', id: entry.id, employeeId: entry.employee_id, after: { paid_on: req.body.paid_on, reference: req.body.payment_reference, net: Number(entry.net) }, reason: req.body.reason });
  res.json({ ok: true });
});
payrollRouter.get('/entries/:id/payslip', validate(idParam, 'params'), async (req, res) => {
  const entry = await findRow('payroll_entries', req.params.id);
  if (!entry) throw notFound();
  await payslip(res, entry);
});
