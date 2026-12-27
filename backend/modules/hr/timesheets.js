import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../../db/pool.js';
import { idParam, validate } from '../../middleware/validate.middleware.js';
import { audit } from '../../services/audit.service.js';
import { addDays, monthEnd, monthOf, monthStart, today, weekday } from '../../utils/dates.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../utils/errors.js';
import { findRow, first, insert, updateRow } from '../../utils/sql.js';
import { isHr, person, relationTo, requireHr, self, supervisor, supervisorsOf } from './access.js';
import { workingDays } from './attendance.js';
import { EMPLOYEE_SELECT, getEmployee, policyFor } from './employees.service.js';
import { claimFile } from './files.js';
import { featureOff, featureOn, isFeatureOn, loadFeatures, requireFeature } from './features.js';
import { notify } from './notify.js';
import { date, id, month as monthSchema, optId, optText, optTime, text } from './schemas.js';

export const timesheetsRouter = Router();

export function periodFor(policy, day) {
  if (policy.timesheet_frequency === 'daily') return { start: day, end: day };
  const start = addDays(day, 1 - weekday(day));
  return { start, end: addDays(start, 6) };
}

/**
 * The timesheets expected in a month (a week belongs to the month it starts
 * in), with what was received. "missing" only flags them: nobody is marked
 * absent because of it.
 */
export async function timesheetStatus(employee, month, db) {
  const policy = await policyFor(employee, db);
  const [from, to] = [monthStart(month), monthEnd(month)];
  const rows = await query('SELECT * FROM timesheets WHERE employee_id = ? AND period_start BETWEEN ? AND ? ORDER BY period_start', [employee.id, from, to], db);
  const days = await workingDays(employee, from, policy.timesheet_frequency === 'weekly' ? addDays(to, 6) : to, db);
  const away = new Set((await query("SELECT work_date FROM attendance_records WHERE employee_id = ? AND work_date BETWEEN ? AND ? AND status IN ('leave','comp_off','holiday','weekly_off','absent')", [employee.id, from, addDays(to, 6)], db)).map((r) => r.work_date));
  const periods = new Map();
  if (policy.timesheet_required) {
    for (const d of days.filter((x) => !away.has(x))) {
      const p = periodFor(policy, d);
      if (monthOf(p.start) === month) periods.set(p.start, { ...p, days: (periods.get(p.start)?.days ?? 0) + 1 });
    }
  }
  for (const r of rows) if (!periods.has(r.period_start)) periods.set(r.period_start, { start: r.period_start, end: r.period_end, days: 1 });
  const now = today();
  return {
    policy,
    periods: [...periods.values()].sort((a, b) => a.start.localeCompare(b.start)).map((p) => {
      const r = rows.find((x) => x.period_start === p.start);
      const due = addDays(p.end, policy.timesheet_deadline_days);
      const received = r && r.status !== 'draft';
      return {
        id: r ? Number(r.id) : null, period_start: p.start, period_end: p.end, days: p.days, due,
        status: received ? r.status : r?.final_outcome ? 'missing' : now > due ? 'missing' : r ? 'draft' : p.start > now ? 'upcoming' : 'due',
        total_hours: Number(r?.total_hours ?? 0), review_note: r?.review_note ?? null, final_outcome: r?.final_outcome ?? null, submitted_at: r?.submitted_at ?? null,
        late: Boolean(r?.submitted_at && r.submitted_at.toISOString().slice(0, 10) > due),
      };
    }),
  };
}

const entries = (timesheetId, db) => query('SELECT x.*, f.file_name FROM timesheet_entries x LEFT JOIN files f ON f.id = x.file_id WHERE x.timesheet_id = ? ORDER BY x.work_date, x.id', [timesheetId], db);
const readEntries = async (timesheetId) => (await entries(timesheetId)).map((e) => ({ ...e, hours: Number(e.hours) }));

timesheetsRouter.get('/me', self, requireFeature('timesheets'), validate(z.object({ month: monthSchema }), 'query'), async (req, res) => {
  res.json({ data: await timesheetStatus(req.employee, req.validatedQuery.month) });
});

const entrySchema = z.object({
  work_date: date, project: optText(150), task_title: text(200), description: optText(5000), work_completed: optText(5000), hours: z.coerce.number().min(0.25).max(24),
  start_time: optTime, end_time: optTime, work_status: z.enum(['completed', 'in_progress', 'blocked']).default('completed'), remarks: optText(500), file_id: optId,
});
timesheetsRouter.put('/me', self, requireFeature('timesheets'), validate(z.object({ work_date: date, entries: z.array(entrySchema).max(100), submit: z.boolean() })), async (req, res) => {
  const { employee } = req;
  const policy = await policyFor(employee);
  const period = periodFor(policy, req.body.work_date);
  const now = today();
  if (period.start > now) throw badRequest('That period has not started');
  if (period.end < employee.joining_date || (employee.exit_date && period.start > employee.exit_date)) throw badRequest('That is outside your employment');
  if (now > addDays(period.end, policy.timesheet_deadline_days + policy.timesheet_correction_days)) throw conflict('The time to submit or correct this timesheet has passed. Contact HR.');
  if (await first("SELECT id FROM payroll_runs WHERE month = ? AND status = 'finalised'", [monthOf(period.start)])) throw conflict('Payroll for that month is final');
  const list = req.body.entries;
  if (req.body.submit) {
    if (!list.length) throw unprocessable('Add at least one task before submitting');
    const problems = [];
    list.forEach((e, i) => {
      if (policy.timesheet_needs_times && (!e.start_time || !e.end_time)) problems.push({ path: `entries.${i}.start_time`, message: 'Enter start and end times' });
    });
    if (policy.timesheet_needs_attachment && !list.some((e) => e.file_id)) problems.push({ path: 'entries', message: 'Attach a file to at least one task' });
    if (problems.length) throw unprocessable('The timesheet is not complete', problems);
  }
  const perDay = {};
  for (const e of list) {
    if (e.work_date < period.start || e.work_date > period.end || e.work_date > now) throw badRequest(`${e.work_date} is outside this timesheet`);
    perDay[e.work_date] = (perDay[e.work_date] ?? 0) + e.hours;
    if (perDay[e.work_date] > 24) throw badRequest(`${e.work_date} has more than 24 hours`);
  }
  const needsApproval = await featureOn('timesheet_approval');
  const sheet = await withTransaction(async (conn) => {
    await query('INSERT IGNORE INTO timesheets (employee_id, period_start, period_end) VALUES (?, ?, ?)', [employee.id, period.start, period.end], conn);
    const row = await first('SELECT * FROM timesheets WHERE employee_id = ? AND period_start = ? FOR UPDATE', [employee.id, period.start], conn);
    if (row.final_outcome) throw conflict('HR has closed this timesheet');
    if (['submitted', 'approved'].includes(row.status)) throw conflict(`This timesheet is already ${row.status}`);
    await query('DELETE FROM timesheet_entries WHERE timesheet_id = ?', [row.id], conn);
    for (const e of list) await insert('timesheet_entries', { ...e, file_id: await claimFile(req, e.file_id, 'timesheet', employee.id, conn), timesheet_id: row.id }, conn);
    const status = req.body.submit ? (needsApproval ? 'submitted' : 'approved') : row.status;
    await updateRow('timesheets', row.id, { status, total_hours: list.reduce((n, e) => n + e.hours, 0), ...(req.body.submit ? { submitted_at: new Date() } : {}) }, conn);
    if (req.body.submit) await audit(req, { action: 'timesheet.submitted', entity: 'timesheet', id: row.id, employeeId: employee.id }, conn);
    return { id: Number(row.id), status };
  });
  if (sheet.status === 'submitted') await notify({ userIds: (await supervisorsOf(employee.id)).map((s) => s.user_id), title: 'Timesheet to review', message: `${employee.full_name} submitted a timesheet for ${period.start}${period.end !== period.start ? ` to ${period.end}` : ''}.`, link: '/team/timesheets' });
  res.json({ data: sheet });
});

/** Overview for a month: each person's counts and hours, plus the timesheets that need attention. */
timesheetsRouter.get('/team', supervisor, requireFeature('timesheets'), validate(z.object({ month: monthSchema, department_id: optId, supervisor_id: optId }), 'query'), async (req, res) => {
  const { month, department_id: dept, supervisor_id: sup } = req.validatedQuery;
  const where = ['e.joining_date <= ?', '(e.exit_date IS NULL OR e.exit_date >= ?)'];
  const args = [monthEnd(month), monthStart(month)];
  if (!isHr(req)) where.push('e.id IN (?)') && args.push(req.teamIds.length ? req.teamIds : [0]);
  if (dept) where.push('e.department_id = ?') && args.push(dept);
  if (sup) where.push('EXISTS (SELECT 1 FROM reporting_assignments r WHERE r.employee_id = e.id AND r.supervisor_id = ? AND r.end_date IS NULL)') && args.push(sup);
  const features = await loadFeatures();
  const people = (await query(`${EMPLOYEE_SELECT} WHERE ${where.join(' AND ')} ORDER BY e.full_name`, args)).filter((e) => isFeatureOn(features, 'timesheets', e));
  const data = [];
  for (const e of people) {
    const { periods } = await timesheetStatus(e, month);
    const count = (s) => periods.filter((p) => p.status === s && !p.final_outcome).length;
    data.push({
      id: Number(e.id), full_name: e.full_name, department: e.department_name, expected: periods.filter((p) => p.status !== 'upcoming').length,
      submitted: count('submitted'), approved: periods.filter((p) => p.status === 'approved' || p.final_outcome === 'accepted').length, rejected: count('rejected') + count('correction'), missing: count('missing'),
      hours: periods.filter((p) => p.status === 'approved' || p.final_outcome === 'accepted').reduce((n, p) => n + p.total_hours, 0), periods,
    });
  }
  res.json({ data });
});

const byId = validate(idParam, 'params');
timesheetsRouter.get('/:id', person, requireFeature('timesheets'), byId, async (req, res) => {
  const row = await findRow('timesheets', req.params.id);
  if (!row) throw notFound('Timesheet not found');
  relationTo(req, row.employee_id);
  const e = await getEmployee(row.employee_id);
  res.json({ data: { ...row, total_hours: Number(row.total_hours), employee_name: e.full_name, required_hours: (await policyFor(e)).timesheet_hours, entries: await readEntries(row.id) } });
});

timesheetsRouter.post('/:id/review', supervisor, requireFeature('timesheets'), byId, validate(z.object({ decision: z.enum(['approved', 'rejected', 'correction']), note: optText(1000) }).refine((v) => v.decision === 'approved' || v.note, { path: ['note'], message: 'Say what needs to change' })), async (req, res) => {
  if (!(await featureOn('timesheet_approval'))) throw featureOff('timesheet_approval');
  const row = await withTransaction(async (conn) => {
    const t = await findRow('timesheets', req.params.id, conn, { lock: true });
    if (!t) throw notFound('Timesheet not found');
    relationTo(req, t.employee_id, ['hr', 'team']);
    if (Number(t.employee_id) === Number(req.employee?.id) && req.user.role !== 'admin') throw forbidden('Someone else must review your timesheet');
    if (t.status !== 'submitted') throw conflict(`This timesheet is ${t.status}, not waiting for review`);
    await updateRow('timesheets', t.id, { status: req.body.decision, reviewed_by: req.user.id, reviewed_at: new Date(), review_note: req.body.note ?? null }, conn);
    await audit(req, { action: `timesheet.${req.body.decision}`, entity: 'timesheet', id: t.id, employeeId: t.employee_id, reason: req.body.note }, conn);
    return t;
  });
  const e = await getEmployee(row.employee_id);
  const word = { approved: 'approved', rejected: 'rejected', correction: 'returned for correction' }[req.body.decision];
  await notify({ userIds: [e.user_id], title: `Timesheet ${word}`, message: `Your timesheet for ${row.period_start} was ${word}.${req.body.note ? ` ${req.body.note}` : ''}`, link: '/my/timesheets' });
  res.json({ ok: true });
});

/** HR's decision on a missing, rejected or unreviewed timesheet, so payroll can go ahead. */
timesheetsRouter.post('/finalise', requireHr, requireFeature('timesheets'), validate(z.object({ employee_id: id, period_start: date, outcome: z.enum(['accepted', 'excused', 'unpaid']).nullable(), reason: text(1000) })), async (req, res) => {
  const e = await getEmployee(req.body.employee_id);
  const period = periodFor(await policyFor(e), req.body.period_start);
  if (await first("SELECT id FROM payroll_runs WHERE month = ? AND status = 'finalised'", [monthOf(period.start)])) throw conflict('Payroll for that month is final. Use a payroll adjustment.');
  await query('INSERT IGNORE INTO timesheets (employee_id, period_start, period_end) VALUES (?, ?, ?)', [e.id, period.start, period.end]);
  const row = await first('SELECT * FROM timesheets WHERE employee_id = ? AND period_start = ?', [e.id, period.start]);
  await updateRow('timesheets', row.id, { final_outcome: req.body.outcome, finalised_by: req.body.outcome ? req.user.id : null, finalised_at: req.body.outcome ? new Date() : null });
  await audit(req, { action: 'timesheet.finalised', entity: 'timesheet', id: row.id, employeeId: e.id, before: { outcome: row.final_outcome }, after: { outcome: req.body.outcome, period: period.start }, reason: req.body.reason });
  await notify({ userIds: [e.user_id], title: 'Timesheet closed by HR', message: `HR recorded your timesheet for ${period.start} as ${req.body.outcome ?? 'open again'}.`, link: '/my/timesheets' });
  res.json({ ok: true });
});
