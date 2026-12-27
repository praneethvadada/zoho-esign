import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../../db/pool.js';
import { idParam, validate } from '../../middleware/validate.middleware.js';
import { audit } from '../../services/audit.service.js';
import { dateRange, today } from '../../utils/dates.js';
import { badRequest, conflict, notFound } from '../../utils/errors.js';
import { findRow, first, insert, updateRow } from '../../utils/sql.js';
import { isHr, person, relationTo, requireHr } from './access.js';
import { cancelApproval, registerApproval, startApproval } from './approvals.js';
import { isMonthLocked, workingDays, writeAttendance } from './attendance.js';
import { getEmployee, policyFor } from './employees.service.js';
import { requireFeature } from './features.js';
import { notify } from './notify.js';
import { date, id, optId, optText } from './schemas.js';

const half = (n) => Math.floor(n * 2) / 2;

/** Balances for a year: quota earned so far, plus adjustments, minus approved and pending days. */
export async function balances(employee, year, asOf = today(), db) {
  const [types, rows, used, policy] = await Promise.all([
    query('SELECT * FROM leave_types WHERE is_archived = 0 ORDER BY name', [], db),
    query('SELECT * FROM leave_balances WHERE employee_id = ? AND year = ?', [employee.id, year], db),
    query("SELECT leave_type_id, status, SUM(days) AS days FROM leave_requests WHERE employee_id = ? AND YEAR(start_date) = ? AND status IN ('approved','pending') GROUP BY leave_type_id, status", [employee.id, year], db),
    policyFor(employee, db),
  ]);
  return types.map((t) => {
    const row = rows.find((r) => r.leave_type_id === t.id);
    const days = (status) => Number(used.find((u) => u.leave_type_id === t.id && u.status === status)?.days ?? 0);
    const quota = row?.quota_override ?? policy.leave_quotas[t.code] ?? t.annual_quota;
    let earned = null;
    if (quota !== null && quota !== undefined) {
      const startMonth = employee.joining_date.slice(0, 4) === String(year) ? Number(employee.joining_date.slice(5, 7)) : employee.joining_date > `${year}` ? 13 : 1;
      const nowMonth = asOf.slice(0, 4) > String(year) ? 12 : asOf.slice(0, 4) < String(year) ? 0 : Number(asOf.slice(5, 7));
      const months = Math.max(0, (t.accrual === 'monthly' ? nowMonth : 12) - startMonth + 1);
      earned = half((Number(quota) * months) / 12) + Number(row?.adjustment ?? 0);
    }
    return {
      leave_type_id: Number(t.id), code: t.code, name: t.name, is_paid: Boolean(t.is_paid), earned, used: days('approved'), pending: days('pending'),
      available: earned === null ? null : earned - days('approved') - days('pending'),
    };
  });
}

registerApproval('leave', {
  label: 'Leave request', feature: 'leave',
  async describe(requestId) {
    const r = await first('SELECT l.*, t.name, e.full_name FROM leave_requests l JOIN leave_types t ON t.id = l.leave_type_id JOIN employees e ON e.id = l.employee_id WHERE l.id = ?', [requestId]);
    return `${r.full_name}: ${r.name}, ${Number(r.days)} day(s) from ${r.start_date} to ${r.end_date}.${r.reason ? ` "${r.reason}"` : ''}`;
  },
  decided: applyDecision,
  after: tellEmployee,
});

async function applyDecision(requestId, status, { req, note }, conn) {
  await updateRow('leave_requests', requestId, { status, decision_note: note }, conn);
  if (status !== 'approved') return;
  const r = await first('SELECT l.*, t.code FROM leave_requests l JOIN leave_types t ON t.id = l.leave_type_id WHERE l.id = ?', [requestId], conn);
  const employee = await getEmployee(r.employee_id, conn);
  for (const day of await workingDays(employee, r.start_date, r.end_date, conn)) {
    await writeAttendance(req, { employeeId: employee.id, day, status: r.is_half_day ? 'half_day' : r.code === 'COMP_OFF' ? 'comp_off' : 'leave', source: 'leave', leaveRequestId: r.id }, conn);
  }
}

async function tellEmployee(requestId, status, _req, note) {
  const r = await findRow('leave_requests', requestId);
  const e = await getEmployee(r.employee_id);
  await notify({ userIds: [e.user_id], title: `Leave ${status}`, message: `Your leave from ${r.start_date} to ${r.end_date} was ${status}.${note ? ` ${note}` : ''}`, link: '/my/leave', template: 'leave_decision', vars: { status, start_date: r.start_date, end_date: r.end_date, note: note ?? '' }, employeeId: e.id });
}

export const leaveRouter = Router();
leaveRouter.use(person, requireFeature('leave'));

leaveRouter.get('/', validate(z.object({ employee_id: optId, year: z.coerce.number().int().min(2000).max(2100).optional() }), 'query'), async (req, res) => {
  const { employee_id: employeeId = req.employee?.id, year = Number(today().slice(0, 4)) } = req.validatedQuery;
  if (!employeeId) throw notFound('Employee not found');
  relationTo(req, employeeId);
  const employee = await getEmployee(employeeId);
  const requests = await query('SELECT l.*, t.name AS leave_type FROM leave_requests l JOIN leave_types t ON t.id = l.leave_type_id WHERE l.employee_id = ? AND YEAR(l.start_date) = ? ORDER BY l.start_date DESC', [employeeId, year]);
  res.json({ data: { year, balances: await balances(employee, year), requests: requests.map((r) => ({ ...r, days: Number(r.days), is_half_day: Boolean(r.is_half_day) })) } });
});

/** Everyone's leave in a period (HR), or the team's. */
leaveRouter.get('/calendar', validate(z.object({ from: date, to: date }), 'query'), async (req, res) => {
  if (!isHr(req) && !req.teamIds.length) return res.json({ data: [] });
  const rows = await query(
    `SELECT l.id, l.employee_id, e.full_name, d.name AS department, t.name AS leave_type, l.start_date, l.end_date, l.days, l.status, l.reason
       FROM leave_requests l JOIN employees e ON e.id = l.employee_id JOIN departments d ON d.id = e.department_id JOIN leave_types t ON t.id = l.leave_type_id
      WHERE l.start_date <= ? AND l.end_date >= ? AND l.status IN ('pending','approved') ${isHr(req) ? '' : 'AND e.id IN (?)'} ORDER BY l.start_date`,
    [req.validatedQuery.to, req.validatedQuery.from, ...(isHr(req) ? [] : [req.teamIds])],
  );
  return res.json({ data: rows.map((r) => ({ ...r, days: Number(r.days) })) });
});

leaveRouter.post('/', validate(z.object({ employee_id: optId, leave_type_id: id, start_date: date, end_date: date, is_half_day: z.boolean().default(false), reason: optText(1000) })), async (req, res) => {
  const { employee_id: other, ...data } = req.body;
  const employeeId = other ?? req.employee?.id;
  if (!employeeId) throw badRequest('Choose an employee');
  const relation = relationTo(req, employeeId, ['hr', 'self']);
  const employee = await getEmployee(employeeId);
  const type = await findRow('leave_types', data.leave_type_id);
  if (!type || type.is_archived) throw badRequest('Choose a leave type');
  if (data.end_date < data.start_date) throw badRequest('The end date is before the start date');
  if (data.start_date.slice(0, 4) !== data.end_date.slice(0, 4)) throw badRequest('Split leave that crosses into a new year into two requests');
  if (data.is_half_day && data.start_date !== data.end_date) throw badRequest('Half-day leave is for one day');
  const working = await workingDays(employee, data.start_date, data.end_date);
  if (!working.length) throw badRequest('There are no working days in that period');
  for (const m of new Set(working.map((d) => d.slice(0, 7)))) if (await isMonthLocked(m)) throw conflict(`Attendance for ${m} is locked`);
  const days = data.is_half_day ? 0.5 : working.length;

  const { requestId, approval } = await withTransaction(async (conn) => {
    await findRow('employees', employeeId, conn, { lock: true }); // one request at a time per person, so balances cannot be overdrawn
    if (await first("SELECT id FROM leave_requests WHERE employee_id = ? AND status IN ('pending','approved') AND start_date <= ? AND end_date >= ?", [employeeId, data.end_date, data.start_date], conn)) throw conflict('There is already leave in that period');
    const balance = (await balances(employee, Number(data.start_date.slice(0, 4)), data.end_date, conn)).find((b) => b.leave_type_id === data.leave_type_id);
    if (balance.available !== null && days > balance.available) throw conflict(`Only ${balance.available} day(s) of ${balance.name} are available`);
    const newId = await insert('leave_requests', { ...data, employee_id: employeeId, days }, conn);
    const started = await startApproval({ type: 'leave', id: newId, employeeId, req, extraSteps: type.needs_hr ? ['hr'] : [] }, conn);
    if (started.status === 'approved') await applyDecision(newId, 'approved', { req }, conn);
    return { requestId: newId, approval: started };
  });
  await approval.announce();
  if (relation === 'hr') await notify({ userIds: [employee.user_id], title: 'Leave entered by HR', message: `${type.name}, ${data.start_date} to ${data.end_date}.`, link: '/my/leave' });
  res.status(201).json({ data: { id: requestId, days, status: approval.status } });
});

leaveRouter.post('/:id/cancel', validate(idParam, 'params'), validate(z.object({ reason: optText(1000) })), async (req, res) => {
  await withTransaction(async (conn) => {
    const r = await findRow('leave_requests', req.params.id, conn, { lock: true });
    if (!r) throw notFound('Request not found');
    const relation = relationTo(req, r.employee_id, ['hr', 'self']);
    if (!['pending', 'approved'].includes(r.status)) throw conflict('This request is already closed');
    if (r.status === 'approved') {
      if (relation !== 'hr' && r.start_date <= today()) throw conflict('This leave has started. Ask HR to change it.');
      for (const m of new Set(dateRange(r.start_date, r.end_date).map((d) => d.slice(0, 7)))) if (await isMonthLocked(m, conn)) throw conflict(`Attendance for ${m} is locked`);
      await query('DELETE FROM attendance_records WHERE leave_request_id = ?', [r.id], conn);
    }
    await updateRow('leave_requests', r.id, { status: 'cancelled' }, conn);
    await cancelApproval('leave', r.id, conn);
    await audit(req, { action: 'leave.cancelled', entity: 'leave', id: r.id, employeeId: r.employee_id, before: { status: r.status }, after: { status: 'cancelled' }, reason: req.body.reason }, conn);
  });
  res.json({ ok: true });
});

leaveRouter.put('/balance', requireHr, validate(z.object({ employee_id: id, leave_type_id: id, year: z.coerce.number().int().min(2000).max(2100), adjustment: z.coerce.number().min(-366).max(366).multipleOf(0.5), quota_override: z.preprocess((v) => (v === '' ? null : v), z.coerce.number().min(0).max(366).nullish()), reason: optText(1000) })), async (req, res) => {
  const { reason, ...row } = req.body;
  const before = await first('SELECT adjustment, quota_override FROM leave_balances WHERE employee_id = ? AND leave_type_id = ? AND year = ?', [row.employee_id, row.leave_type_id, row.year]);
  await query('INSERT INTO leave_balances (employee_id, leave_type_id, year, adjustment, quota_override) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE adjustment = VALUES(adjustment), quota_override = VALUES(quota_override)', [row.employee_id, row.leave_type_id, row.year, row.adjustment, row.quota_override ?? null]);
  await audit(req, { action: 'leave.balance_changed', entity: 'leave', employeeId: row.employee_id, before, after: row, reason });
  res.json({ ok: true });
});
