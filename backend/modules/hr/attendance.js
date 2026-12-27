import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../../db/pool.js';
import { idParam, validate } from '../../middleware/validate.middleware.js';
import { audit } from '../../services/audit.service.js';
import { dateRange, maxDate, minDate, monthEnd, monthOf, monthStart, today, weekday } from '../../utils/dates.js';
import { badRequest, conflict, forbidden, notFound } from '../../utils/errors.js';
import { findRow, first, insert, updateRow } from '../../utils/sql.js';
import { isHr, relationTo, requireHr, self, supervisor, supervisorsOf } from './access.js';
import { effectivePolicy } from './policies.js';
import { featureOff, featureOn, requireFeature } from './features.js';
import { notify } from './notify.js';
import { date, id, month as monthSchema, optId, optText, text } from './schemas.js';

export const STATUSES = ['present', 'absent', 'half_day', 'leave', 'wfh', 'holiday', 'weekly_off', 'comp_off'];

/**
 * Each employee's calendar: for a date, is it a working day, weekly off or
 * holiday? Order: employee's own days, then the shift on that date (temporary
 * first), then the category.
 */
export async function calendars(employees, from, to, db) {
  if (!employees.length) return () => 'working';
  const [holidays, shifts, categories] = await Promise.all([
    query('SELECT holiday_date, name, branch_id FROM holidays WHERE is_archived = 0 AND holiday_date BETWEEN ? AND ?', [from, to], db),
    query('SELECT a.*, s.work_days, s.required_hours FROM shift_assignments a JOIN shifts s ON s.id = a.shift_id WHERE a.employee_id IN (?) ORDER BY a.is_temporary DESC, a.start_date DESC, a.id DESC', [employees.map((e) => e.id)], db),
    query('SELECT id, policies FROM employment_categories', [], db),
  ]);
  const byId = new Map(employees.map((e) => [Number(e.id), { ...e, policy: effectivePolicy(categories.find((c) => c.id === e.category_id), e) }]));
  return (employeeId, day) => {
    const e = byId.get(Number(employeeId));
    if (holidays.some((h) => h.holiday_date === day && (!h.branch_id || h.branch_id === e.branch_id))) return 'holiday';
    const shift = shifts.find((s) => s.employee_id === e.id && s.start_date <= day && (!s.end_date || s.end_date >= day));
    return (e.work_days ?? shift?.work_days ?? e.policy.work_days).includes(weekday(day)) ? 'working' : 'weekly_off';
  };
}

export const employedOn = (e, day) => day >= e.joining_date && (!e.exit_date || day <= e.exit_date);
export const isMonthLocked = async (month, db) => Boolean(await first('SELECT id FROM attendance_locks WHERE month = ?', [month], db));

/** The one place attendance is written, so locks and history always apply. */
export async function writeAttendance(req, { employeeId, day, status, remarks, reason, source, leaveRequestId = null }, conn) {
  const locked = await isMonthLocked(monthOf(day), conn);
  if (locked && (source !== 'hr' || !reason)) throw conflict(`Attendance for ${monthOf(day)} is locked. HR can correct it by giving a reason.`);
  const before = await first('SELECT * FROM attendance_records WHERE employee_id = ? AND work_date = ? FOR UPDATE', [employeeId, day], conn);
  const row = { status, remarks: remarks ?? null, marked_by: req?.user?.id ?? null, source, leave_request_id: leaveRequestId };
  if (before) {
    if (before.status === status && (before.remarks ?? null) === row.remarks && Number(before.leave_request_id) === Number(leaveRequestId)) return false;
    await updateRow('attendance_records', before.id, row, conn);
  } else await insert('attendance_records', { ...row, employee_id: employeeId, work_date: day }, conn);
  if (before?.status || locked) {
    await audit(req, { action: 'attendance.corrected', entity: 'attendance', id: before?.id, employeeId, before: { date: day, status: before?.status ?? null, remarks: before?.remarks ?? null }, after: { date: day, status, remarks: row.remarks, after_lock: locked }, reason }, conn);
  }
  return true;
}

export const attendanceRouter = Router();
const range = z.object({ month: monthSchema });

async function monthView(employees, month) {
  const [from, to] = [monthStart(month), monthEnd(month)];
  if (!employees.length) return { month, locked: await isMonthLocked(month), days: dateRange(from, to), employees: [] };
  const rows = await query('SELECT a.*, l.is_half_day, t.name AS leave_name FROM attendance_records a LEFT JOIN leave_requests l ON l.id = a.leave_request_id LEFT JOIN leave_types t ON t.id = l.leave_type_id WHERE a.employee_id IN (?) AND a.work_date BETWEEN ? AND ?', [employees.map((e) => e.id), from, to]);
  const byKey = new Map(rows.map((r) => [`${r.employee_id}:${r.work_date}`, r]));
  const dayType = await calendars(employees, from, to);
  const now = today();
  return {
    month, locked: await isMonthLocked(month), days: dateRange(from, to),
    employees: employees.map((e) => {
      const days = Object.fromEntries(dateRange(from, to).filter((d) => employedOn(e, d)).map((d) => {
        const r = byKey.get(`${e.id}:${d}`);
        const type = dayType(e.id, d);
        const status = r?.status ?? (type === 'working' ? (d <= now ? 'unmarked' : null) : type);
        return [d, { status, remarks: r?.remarks ?? null, check_in: r?.check_in ?? null, check_out: r?.check_out ?? null, leave: r?.leave_name ?? null }];
      }));
      const totals = {};
      for (const { status } of Object.values(days)) if (status) totals[status] = (totals[status] ?? 0) + 1;
      return { id: Number(e.id), full_name: e.full_name, employee_code: e.employee_code, department: e.department_name, days, totals };
    }),
  };
}
const EMPLOYEES = 'SELECT e.*, d.name AS department_name FROM employees e JOIN departments d ON d.id = e.department_id';

// --- The employee's own records: always available, whatever the attendance-login switch says ---
attendanceRouter.get('/me', self, validate(range, 'query'), async (req, res) => {
  const view = await monthView(await query(`${EMPLOYEES} WHERE e.id = ?`, [req.employee.id]), req.validatedQuery.month);
  const corrections = await query('SELECT * FROM attendance_corrections WHERE employee_id = ? ORDER BY id DESC LIMIT 30', [req.employee.id]);
  const now = today();
  res.json({ data: { ...view, corrections, today: await first('SELECT status, check_in, check_out FROM attendance_records WHERE employee_id = ? AND work_date = ?', [req.employee.id, now]) } });
});

attendanceRouter.post('/me/:action', self, validate(z.object({ action: z.enum(['check-in', 'check-out']) }), 'params'), requireFeature('attendance_login'), async (req, res) => {
  const now = today();
  if (!employedOn(req.employee, now)) throw conflict(now < req.employee.joining_date ? `Attendance starts on your joining date, ${req.employee.joining_date}` : 'Your employment has ended');
  if (await isMonthLocked(monthOf(now))) throw conflict('Attendance for this month is locked');
  const column = req.params.action === 'check-in' ? 'check_in' : 'check_out';
  if (column === 'check_out') {
    const row = await first('SELECT id, check_in FROM attendance_records WHERE employee_id = ? AND work_date = ?', [req.employee.id, now]);
    if (!row?.check_in) throw conflict('Check in first');
    await updateRow('attendance_records', row.id, { check_out: new Date() });
  } else {
    // Checking in records the time; the day's status is still confirmed by a manager unless managers do not mark attendance.
    const status = (await featureOn('manager_attendance')) ? null : 'present';
    await query('INSERT INTO attendance_records (employee_id, work_date, status, check_in, source) VALUES (?, ?, ?, UTC_TIMESTAMP(), ?) ON DUPLICATE KEY UPDATE check_in = COALESCE(check_in, VALUES(check_in))', [req.employee.id, now, status, 'self']);
  }
  await audit(req, { action: `attendance.${req.params.action}`, entity: 'attendance', employeeId: req.employee.id });
  res.json({ data: await first('SELECT status, check_in, check_out FROM attendance_records WHERE employee_id = ? AND work_date = ?', [req.employee.id, now]) });
});

attendanceRouter.post('/me-corrections', self, validate(z.object({ work_date: date, requested_status: z.enum(['present', 'half_day', 'wfh', 'comp_off']), reason: text(1000) })), async (req, res) => {
  const { work_date: day } = req.body;
  if (day > today() || !employedOn(req.employee, day)) throw badRequest('Choose a past working date');
  if (await isMonthLocked(monthOf(day))) throw conflict('That month is locked. Contact HR.');
  const correctionId = await insert('attendance_corrections', { ...req.body, employee_id: req.employee.id });
  await notify({ userIds: (await supervisorsOf(req.employee.id)).map((s) => s.user_id), title: 'Attendance correction requested', message: `${req.employee.full_name} asks for ${day} to be changed to ${req.body.requested_status.replace('_', ' ')}.`, link: '/team/attendance' });
  res.status(201).json({ data: { id: correctionId } });
});

// --- Team and HR -------------------------------------------------------------------
/** HR can narrow to a department, manager or person; managers only ever get their team. */
const filters = { department_id: optId, supervisor_id: optId, employee_id: optId };
async function scoped(req, q, from, to) {
  const where = ['e.joining_date <= ?', '(e.exit_date IS NULL OR e.exit_date >= ?)'];
  const args = [to, from];
  if (!isHr(req)) where.push('e.id IN (?)') && args.push(req.teamIds.length ? req.teamIds : [0]);
  if (q.department_id) where.push('e.department_id = ?') && args.push(q.department_id);
  if (q.employee_id) where.push('e.id = ?') && args.push(q.employee_id);
  if (q.supervisor_id) where.push('EXISTS (SELECT 1 FROM reporting_assignments r WHERE r.employee_id = e.id AND r.supervisor_id = ? AND r.end_date IS NULL)') && args.push(q.supervisor_id);
  return query(`${EMPLOYEES} WHERE ${where.join(' AND ')} ORDER BY e.full_name`, args);
}

export async function daySummary(employees, day) {
  const dayType = await calendars(employees, day, day);
  const rows = employees.length ? await query('SELECT a.*, u.name AS marked_by_name FROM attendance_records a LEFT JOIN users u ON u.id = a.marked_by WHERE a.work_date = ? AND a.employee_id IN (?)', [day, employees.map((e) => e.id)]) : [];
  const people = employees.map((e) => {
    const r = rows.find((x) => x.employee_id === e.id);
    return { id: Number(e.id), full_name: e.full_name, employee_code: e.employee_code, department: e.department_name, day_type: dayType(e.id, day), status: r?.status ?? null, remarks: r?.remarks ?? null, check_in: r?.check_in ?? null, check_out: r?.check_out ?? null, marked_by: r?.marked_by_name ?? null };
  });
  const count = (...s) => people.filter((p) => s.includes(p.status)).length;
  return {
    people,
    stats: { total: people.length, present: count('present', 'wfh'), absent: count('absent'), half_day: count('half_day'), on_leave: count('leave', 'comp_off'),
      /** Checked in themselves, waiting for the manager to confirm. */
      pending: people.filter((p) => !p.status && p.check_in).length, not_marked: people.filter((p) => !p.status && p.day_type === 'working').length },
  };
}

attendanceRouter.get('/day', supervisor, validate(z.object({ date, ...filters }), 'query'), async (req, res) => {
  const { date: day, ...q } = req.validatedQuery;
  res.json({ data: { date: day, locked: await isMonthLocked(monthOf(day)), ...(await daySummary(await scoped(req, q, day, day), day)) } });
});

attendanceRouter.get('/month', supervisor, validate(z.object({ month: monthSchema, ...filters }), 'query'), async (req, res) => {
  const { month, ...q } = req.validatedQuery;
  res.json({ data: await monthView(await scoped(req, q, monthStart(month), monthEnd(month)), month) });
});

const markSchema = z.object({ date, reason: optText(1000), entries: z.array(z.object({ employee_id: id, status: z.enum(STATUSES), remarks: optText(500) })).min(1).max(1000) });
attendanceRouter.post('/mark', supervisor, validate(markSchema), async (req, res) => {
  const { date: day, entries, reason } = req.body;
  const hr = isHr(req);
  if (!hr && !(await featureOn('manager_attendance'))) throw featureOff('manager_attendance');
  if (day > today()) throw badRequest('Attendance cannot be marked for a future date');
  let changed = 0;
  await withTransaction(async (conn) => {
    for (const entry of entries) {
      relationTo(req, entry.employee_id, ['hr', 'team']);
      const e = await findRow('employees', entry.employee_id, conn);
      if (!e || !employedOn(e, day)) throw badRequest(`${e?.full_name ?? 'Someone'} was not employed on ${day}`);
      const existing = await first('SELECT leave_request_id, status FROM attendance_records WHERE employee_id = ? AND work_date = ?', [e.id, day], conn);
      // Leave comes from an approved request. Keep the link while the status still says so.
      const keep = existing?.leave_request_id && existing.status === entry.status ? existing.leave_request_id : null;
      if (entry.status === 'leave' && !keep && !hr) throw badRequest(`${e.full_name} has no approved leave on ${day}`);
      if (await writeAttendance(req, { employeeId: e.id, day, status: entry.status, remarks: entry.remarks, reason, source: hr ? 'hr' : 'manager', leaveRequestId: keep }, conn)) changed++;
    }
  });
  res.json({ data: { changed } });
});

attendanceRouter.get('/corrections', supervisor, async (req, res) => {
  const rows = await query("SELECT c.*, e.full_name FROM attendance_corrections c JOIN employees e ON e.id = c.employee_id WHERE c.status = 'pending' ORDER BY c.id");
  res.json({ data: rows.filter((r) => Number(r.employee_id) !== Number(req.employee?.id) && (isHr(req) || req.teamIds.includes(Number(r.employee_id)))) });
});
attendanceRouter.post('/corrections/:id', supervisor, validate(idParam, 'params'), validate(z.object({ approve: z.boolean(), note: optText(1000) })), async (req, res) => {
  const hr = isHr(req);
  if (!hr && !(await featureOn('manager_attendance'))) throw featureOff('manager_attendance');
  const c = await withTransaction(async (conn) => {
    const row = await findRow('attendance_corrections', req.params.id, conn, { lock: true });
    if (!row) throw notFound('Request not found');
    relationTo(req, row.employee_id, ['hr', 'team']);
    if (Number(row.employee_id) === Number(req.employee?.id) && req.user.role !== 'admin') throw forbidden('Someone else must decide your request');
    if (row.status !== 'pending') throw conflict('Already decided');
    await updateRow('attendance_corrections', row.id, { status: req.body.approve ? 'approved' : 'rejected', decided_by: req.user.id, decision_note: req.body.note }, conn);
    if (req.body.approve) await writeAttendance(req, { employeeId: row.employee_id, day: row.work_date, status: row.requested_status, remarks: 'Regularised', reason: row.reason, source: hr ? 'hr' : 'regularisation' }, conn);
    return row;
  });
  const owner = await findRow('employees', c.employee_id);
  await notify({ userIds: [owner.user_id], title: `Attendance correction ${req.body.approve ? 'approved' : 'rejected'}`, message: `Your request for ${c.work_date} was ${req.body.approve ? 'approved' : 'rejected'}.${req.body.note ? ` ${req.body.note}` : ''}`, link: '/my/attendance', template: 'attendance_notification' });
  res.json({ ok: true });
});

attendanceRouter.post('/locks', requireHr, validate(z.object({ month: monthSchema, locked: z.boolean(), reason: optText(1000) })), async (req, res) => {
  const { month, locked, reason } = req.body;
  if (!locked) {
    if (await first("SELECT id FROM payroll_runs WHERE month = ? AND status = 'finalised'", [month])) throw conflict('Payroll for this month is final, so its attendance stays locked. HR can still correct a day by giving a reason.');
    if (!reason) throw badRequest('Give a reason for unlocking');
    await query('DELETE FROM attendance_locks WHERE month = ?', [month]);
  } else await query('INSERT IGNORE INTO attendance_locks (month, locked_by) VALUES (?, ?)', [month, req.user.id]);
  await audit(req, { action: locked ? 'attendance.locked' : 'attendance.unlocked', entity: 'attendance', after: { month }, reason });
  res.json({ ok: true });
});

/** Working days in a period for one employee, limited to their employment. */
export async function workingDays(employee, from, to, db) {
  const [a, b] = [maxDate(from, employee.joining_date), minDate(to, employee.exit_date ?? to)];
  if (a > b) return [];
  const dayType = await calendars([employee], a, b, db);
  return dateRange(a, b).filter((d) => dayType(employee.id, d) === 'working');
}
