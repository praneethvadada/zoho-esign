import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../../db/pool.js';
import { idParam, validate } from '../../middleware/validate.middleware.js';
import { audit } from '../../services/audit.service.js';
import { dateRange, formatLong, monthOf, monthStart, today } from '../../utils/dates.js';
import { badRequest, conflict, notFound } from '../../utils/errors.js';
import { findRow, first, insert, updateRow } from '../../utils/sql.js';
import { requireHr, self } from './access.js';
import { calendars, employedOn } from './attendance.js';
import { appliesTo } from './documents.service.js';
import { endAccess, getEmployee, recordTerms } from './employees.service.js';
import { requireFeature } from './features.js';
import { claimFile } from './files.js';
import { balances } from './leave.js';
import { hrUserIds, notify } from './notify.js';
import { payFor } from './payroll.js';
import { date, id, optId, optText, text } from './schemas.js';
import { timesheetStatus } from './timesheets.js';

export const TERMINATION_REASONS = ['Poor performance', 'Repeated absenteeism', 'Incomplete timesheets', 'Failure to meet work expectations', 'Policy violation', 'Misconduct', 'Contract completion', 'Organisational requirements', 'Voluntary resignation', 'Internship completed', 'Other'];
const CLEARANCES = [['attendance', 'Attendance is complete'], ['timesheets', 'Timesheets are reviewed'], ['leave', 'Leave is settled'], ['assets', 'Company assets are returned'], ['team', 'Team is reassigned'], ['settlement', 'Final compensation is calculated'], ['documents', 'Exit documents are issued']];

/** What still stands in the way of each clearance item, worked out from the records. */
async function openItems(exit, e) {
  const month = monthOf(exit.last_working_date);
  const until = exit.last_working_date < today() ? exit.last_working_date : today();
  const from = monthStart(month) > until ? until : monthStart(month);
  const dayType = await calendars([e], from, until);
  const marked = new Set((await query('SELECT work_date FROM attendance_records WHERE employee_id = ? AND status IS NOT NULL AND work_date BETWEEN ? AND ?', [e.id, from, until])).map((r) => r.work_date));
  const unmarked = dateRange(from, until).filter((d) => employedOn(e, d) && dayType(e.id, d) === 'working' && !marked.has(d)).length;
  const sheets = (await timesheetStatus(e, month)).periods.filter((p) => !p.final_outcome && !['approved', 'upcoming'].includes(p.status)).length;
  const count = async (sql, ...args) => Number((await first(sql, args)).n);
  const [leave, assets, team, issued] = await Promise.all([
    count("SELECT COUNT(*) AS n FROM leave_requests WHERE employee_id = ? AND status = 'pending'", e.id),
    count('SELECT COUNT(*) AS n FROM asset_assignments WHERE employee_id = ? AND returned_on IS NULL', e.id),
    count("SELECT COUNT(*) AS n FROM reporting_assignments r JOIN employees x ON x.id = r.employee_id WHERE r.supervisor_id = ? AND r.end_date IS NULL AND x.status <> 'exited'", e.id),
    query("SELECT t.code FROM generated_documents g JOIN document_types t ON t.id = g.type_id WHERE g.employee_id = ? AND g.status = 'final' AND g.created_at >= ?", [e.id, exit.created_at]),
  ]);
  const missing = exit.documents.filter((c) => !issued.some((g) => g.code === c));
  return {
    attendance: unmarked && `${unmarked} working day(s) not marked in ${month}`, timesheets: sheets && `${sheets} timesheet(s) undecided in ${month}`, leave: leave && `${leave} leave request(s) undecided`,
    assets: assets && `${assets} asset(s) not returned`, team: team && `${team} person(s) still report to them`, settlement: !exit.settlement && 'Not calculated yet', documents: missing.length && `Not issued yet: ${missing.join(', ').replace(/_/g, ' ').toLowerCase()}`,
  };
}

async function begin(exitId, e, data, conn, req) {
  await updateRow('employees', e.id, { status: 'on_notice', exit_date: data.last_working_date }, conn);
  for (const [item, title] of CLEARANCES) await insert('exit_clearances', { exit_id: exitId, item_key: item, title }, conn);
  await query("UPDATE employment_extensions SET status = 'cancelled' WHERE employee_id = ? AND status IN ('pending_approval','pending_document','scheduled')", [e.id], conn);
  await audit(req, { action: `exit.${data.kind}_started`, entity: 'exit', id: exitId, employeeId: e.id, before: { status: e.status, end_date: e.end_date }, after: { last_working_date: data.last_working_date, reason: data.reason, documents: data.documents } }, conn);
}

async function checkDates(e, data, conn) {
  if (data.last_working_date < e.joining_date) throw badRequest('The last working date is before the joining date');
  const after = await first("SELECT r.month FROM payroll_entries p JOIN payroll_runs r ON r.id = p.run_id WHERE p.employee_id = ? AND r.status = 'finalised' AND r.month > ? LIMIT 1", [e.id, monthOf(data.last_working_date)], conn);
  if (after) throw conflict(`Pay for ${after.month} is already final, which is after that last working date`);
}

async function checkDocuments(e, codes) {
  const types = await query("SELECT * FROM document_types WHERE stage = 'exit' AND is_archived = 0");
  for (const code of codes) {
    const type = types.find((t) => t.code === code);
    if (!type) throw badRequest('Choose exit documents from the list');
    if (!appliesTo(type, e.category_id)) throw conflict(`${type.name} is not used for ${e.category_name}`);
  }
}

export const exitsRouter = Router();
const active = requireFeature('exit_management');

// --- Resignation by the employee ---------------------------------------------------------------
exitsRouter.get('/mine', self, async (req, res) => {
  res.json({ data: await first("SELECT id, kind, reason, notice_date, last_working_date, status, created_at FROM employee_exits WHERE employee_id = ? AND kind = 'resignation' ORDER BY id DESC LIMIT 1", [req.employee.id]) });
});
exitsRouter.post('/resign', self, active, requireFeature('resignation_requests'), validate(z.object({ last_working_date: date, remarks: text(5000) })), async (req, res) => {
  const e = await getEmployee(req.employee.id);
  if (req.body.last_working_date < today()) throw badRequest('Choose a future date');
  const exitId = await withTransaction(async (conn) => {
    await findRow('employees', e.id, conn, { lock: true });
    if (await first("SELECT id FROM employee_exits WHERE employee_id = ? AND status IN ('requested','in_progress')", [e.id], conn)) throw conflict('A resignation or exit is already open');
    const newId = await insert('employee_exits', { employee_id: e.id, kind: 'resignation', reason: 'Voluntary resignation', notice_date: today(), ...req.body, scheduled_end_date: e.end_date, documents: [], status: 'requested', created_by: req.user.id }, conn);
    await audit(req, { action: 'exit.resignation_requested', entity: 'exit', id: newId, employeeId: e.id, after: { last_working_date: req.body.last_working_date } }, conn);
    return newId;
  });
  await notify({ userIds: await hrUserIds(), title: `${e.full_name} has resigned`, message: `Requested last working date: ${formatLong(req.body.last_working_date)}.`, link: `/hr/exits/${exitId}` });
  res.status(201).json({ data: { id: exitId } });
});

// --- HR ---------------------------------------------------------------------------------------------
exitsRouter.use(requireHr, active);
exitsRouter.get('/', async (_req, res) => {
  res.json({ data: await query('SELECT x.id, x.employee_id, x.kind, x.reason, x.notice_date, x.last_working_date, x.status, x.completed_at, e.full_name, e.employee_code, (SELECT COUNT(*) FROM exit_clearances c WHERE c.exit_id = x.id AND c.cleared_at IS NULL) AS open_items FROM employee_exits x JOIN employees e ON e.id = x.employee_id ORDER BY x.id DESC LIMIT 500'), reasons: TERMINATION_REASONS });
});

const startSchema = z.object({
  employee_id: id, kind: z.enum(['termination', 'resignation', 'completion']), reason: z.enum(TERMINATION_REASONS), notice_date: date, last_working_date: date, remarks: optText(10_000), file_id: optId,
  /** Nothing is issued unless HR chooses it here. */
  documents: z.array(z.string().max(60)).max(20).default([]),
});
exitsRouter.post('/', validate(startSchema), async (req, res) => {
  const b = req.body;
  const e = await getEmployee(b.employee_id);
  await checkDocuments(e, b.documents);
  const exitId = await withTransaction(async (conn) => {
    const now = await findRow('employees', e.id, conn, { lock: true });
    if (now.status === 'exited') throw conflict('This person has already left');
    if (await first("SELECT id FROM employee_exits WHERE employee_id = ? AND status IN ('requested','in_progress')", [e.id], conn)) throw conflict('An exit is already open for this person');
    await checkDates(e, b, conn);
    const newId = await insert('employee_exits', { ...b, file_id: await claimFile(req, b.file_id, 'exit', e.id, conn), scheduled_end_date: e.end_date, status: 'in_progress', created_by: req.user.id }, conn);
    await begin(newId, now, b, conn, req);
    return newId;
  });
  res.status(201).json({ data: { id: exitId } });
});

const byId = validate(idParam, 'params');
async function load(exitId, statuses) {
  const exit = await findRow('employee_exits', exitId);
  if (!exit) throw notFound('Exit not found');
  if (statuses && !statuses.includes(exit.status)) throw conflict(`This exit is ${exit.status.replace('_', ' ')}`);
  return { exit, e: await getEmployee(exit.employee_id) };
}

exitsRouter.get('/:id', byId, async (req, res) => {
  const { exit, e } = await load(req.params.id);
  const open = exit.status === 'in_progress' ? await openItems(exit, e) : {};
  const [items, documents, adjustments] = await Promise.all([
    query('SELECT c.*, u.name AS cleared_by_name FROM exit_clearances c LEFT JOIN users u ON u.id = c.cleared_by WHERE c.exit_id = ? ORDER BY c.id', [exit.id]),
    query("SELECT g.id, g.title, g.status, t.code FROM generated_documents g JOIN document_types t ON t.id = g.type_id WHERE g.employee_id = ? AND t.stage = 'exit' AND g.created_at >= ? AND g.status <> 'void' ORDER BY g.id", [e.id, exit.created_at]),
    query('SELECT * FROM payroll_adjustments WHERE employee_id = ? AND month = ?', [e.id, monthOf(exit.last_working_date)]),
  ]);
  const types = (await query("SELECT id, code, name, category_ids FROM document_types WHERE stage = 'exit' AND is_archived = 0 ORDER BY name")).filter((t) => appliesTo(t, e.category_id));
  res.json({ data: { ...exit, employee: { id: Number(e.id), full_name: e.full_name, employee_code: e.employee_code, designation: e.designation_name, category: e.category_name, joining_date: e.joining_date, status: e.status }, clearances: items.map((c) => ({ ...c, blocked: open[c.item_key] || null })), issued: documents, adjustments, available_documents: types } });
});

/** Accept a resignation (HR confirms the date), or change the documents and date while the exit is open. */
exitsRouter.put('/:id', byId, validate(z.object({ last_working_date: date, documents: z.array(z.string().max(60)).max(20), remarks: optText(10_000) })), async (req, res) => {
  const { exit, e } = await load(req.params.id, ['requested', 'in_progress']);
  await checkDocuments(e, req.body.documents);
  await withTransaction(async (conn) => {
    await checkDates(e, req.body, conn);
    const accept = exit.status === 'requested';
    await updateRow('employee_exits', exit.id, { ...req.body, remarks: req.body.remarks ?? exit.remarks, status: 'in_progress', settlement: exit.last_working_date === req.body.last_working_date ? undefined : null }, conn);
    if (accept) await begin(exit.id, e, { ...exit, ...req.body }, conn, req);
    else {
      await updateRow('employees', e.id, { exit_date: req.body.last_working_date }, conn);
      await audit(req, { action: 'exit.updated', entity: 'exit', id: exit.id, employeeId: e.id, before: { last_working_date: exit.last_working_date, documents: exit.documents }, after: req.body }, conn);
    }
  });
  if (exit.status === 'requested') await notify({ userIds: [e.user_id], title: 'Your resignation has been accepted', message: `Your last working date is ${formatLong(req.body.last_working_date)}.`, link: '/my/resignation', template: 'termination', vars: { last_working_date: formatLong(req.body.last_working_date) }, employeeId: e.id });
  res.json({ ok: true });
});

exitsRouter.post('/:id/cancel', byId, validate(z.object({ reason: text(1000) })), async (req, res) => {
  const { exit, e } = await load(req.params.id, ['requested', 'in_progress']);
  await withTransaction(async (conn) => {
    await updateRow('employee_exits', exit.id, { status: exit.status === 'requested' ? 'rejected' : 'cancelled' }, conn);
    if (exit.status === 'in_progress') {
      await updateRow('employees', e.id, { status: e.joining_date <= today() ? 'active' : 'pre_joining', exit_date: null }, conn);
      if (exit.access_ended_at && e.user_id) await updateRow('users', e.user_id, { is_active: 1 }, conn);
    }
    await audit(req, { action: 'exit.cancelled', entity: 'exit', id: exit.id, employeeId: e.id, reason: req.body.reason }, conn);
  });
  await notify({ userIds: [e.user_id], title: exit.status === 'requested' ? 'Your resignation was not accepted' : 'Your exit was cancelled', message: 'Contact HR for details.', link: '/' });
  res.json({ ok: true });
});

/** Final pay for the last month, from attendance, leave, timesheets and adjustments. It is paid through that month's payroll. */
exitsRouter.post('/:id/settlement', byId, async (req, res) => {
  const { exit, e } = await load(req.params.id, ['in_progress']);
  const month = monthOf(exit.last_working_date);
  const pay = await payFor(e, month);
  const settlement = { month, calculated_at: new Date().toISOString(), ...pay, leave: (await balances(e, Number(month.slice(0, 4)), exit.last_working_date)).filter((b) => b.available !== null).map(({ name, available }) => ({ name, available })) };
  await updateRow('employee_exits', exit.id, { settlement });
  await audit(req, { action: 'exit.settlement_calculated', entity: 'exit', id: exit.id, employeeId: e.id, after: { month, net: pay.net } });
  res.json({ data: settlement });
});

exitsRouter.put('/:id/clearances/:item', validate(z.object({ id, item: z.string().max(60) }), 'params'), validate(z.object({ cleared: z.boolean(), note: optText(500) })), async (req, res) => {
  const { exit, e } = await load(req.params.id, ['in_progress']);
  const item = await first('SELECT * FROM exit_clearances WHERE exit_id = ? AND item_key = ?', [exit.id, req.params.item]);
  if (!item) throw notFound();
  const problem = req.body.cleared ? (await openItems(exit, e))[item.item_key] : null;
  if (problem && !req.body.note) throw conflict(`${problem}. Resolve it, or clear it with a note saying why.`);
  await updateRow('exit_clearances', item.id, { cleared_at: req.body.cleared ? new Date() : null, cleared_by: req.body.cleared ? req.user.id : null, note: req.body.note ?? null });
  await audit(req, { action: 'exit.clearance', entity: 'exit', id: exit.id, employeeId: e.id, after: { item: item.title, cleared: req.body.cleared, overridden: problem || undefined }, reason: req.body.note });
  res.json({ ok: true });
});

exitsRouter.post('/:id/complete', byId, async (req, res) => {
  const { exit, e } = await load(req.params.id, ['in_progress']);
  if (exit.last_working_date > today()) throw conflict(`The last working date is ${formatLong(exit.last_working_date)}. Complete the exit on or after it.`);
  const [{ n }] = await query('SELECT COUNT(*) AS n FROM exit_clearances WHERE exit_id = ? AND cleared_at IS NULL', [exit.id]);
  if (n) throw conflict(`${n} clearance item(s) are still open`);
  await withTransaction(async (conn) => {
    await updateRow('employee_exits', exit.id, { status: 'completed', completed_at: new Date(), access_ended_at: exit.access_ended_at ?? new Date() }, conn);
    await updateRow('employees', e.id, { status: 'exited', archived_at: new Date() }, conn);
    await query('UPDATE reporting_assignments SET end_date = ? WHERE (employee_id = ? OR supervisor_id = ?) AND end_date IS NULL', [exit.last_working_date, e.id, e.id], conn);
    await endAccess(e, req, conn);
    await recordTerms(e.id, { kind: exit.kind, effectiveFrom: exit.last_working_date, reason: exit.reason, userId: req.user.id }, conn);
    await audit(req, { action: 'exit.completed', entity: 'exit', id: exit.id, employeeId: e.id }, conn);
  });
  res.json({ ok: true });
});

/** Scheduler: end access the day after the last working date, even if the paperwork is not finished. */
export async function endDueAccess() {
  const due = await query("SELECT * FROM employee_exits WHERE status = 'in_progress' AND access_ended_at IS NULL AND last_working_date < ?", [today()]);
  for (const exit of due) {
    await withTransaction(async (conn) => {
      await endAccess(await getEmployee(exit.employee_id, conn), null, conn);
      await updateRow('employee_exits', exit.id, { access_ended_at: new Date() }, conn);
    });
  }
  return due.length;
}
