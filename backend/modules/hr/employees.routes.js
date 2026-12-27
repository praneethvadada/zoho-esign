import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../../db/pool.js';
import { idParam, validate } from '../../middleware/validate.middleware.js';
import { audit } from '../../services/audit.service.js';
import { today } from '../../utils/dates.js';
import { badRequest, conflict, notFound } from '../../utils/errors.js';
import { fromXlsx, toXlsx } from '../../utils/spreadsheet.js';
import { findRow, insert, likePattern, updateRow } from '../../utils/sql.js';
import { isHr, person, relationTo, requireHr, self, supervisorsOf } from './access.js';
import { addCompensation, compensationOn, compensationSchema, listCompensation } from './compensation.service.js';
import { EMPLOYEE_SELECT, activateAccount, createEmployee, getEmployee, missingProfileParts, policyFor, privateDetails, updateEmployee } from './employees.service.js';
import { requireFeature } from './features.js';
import { sendBuffer, singleUpload } from './files.js';
import { policyOverrideSchema } from './policies.js';
import { date, email, endAfterStart, id, optDate, optId, optInt, optText, paging, phone, text, weekdays } from './schemas.js';

const personal = {
  phone, date_of_birth: optDate, gender: optText(30), address: optText(1000), photo_file_id: optId,
  emergency_contacts: z.array(z.object({ name: text(150), relationship: optText(80), phone })).max(5),
  education: z.array(z.object({ qualification: text(150), institution: text(200), year_completed: optInt(1950, 2100), grade: optText(40) })).max(15),
  skills: z.array(z.object({ name: text(120), level: optText(40) })).max(50),
  bank: z.object({ account_name: text(150), account_number: z.string().trim().regex(/^\d{6,20}$/, 'Digits only'), ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Enter a valid IFSC'), bank_name: text(150) }).nullable(),
  pan: z.string().trim().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'Enter a valid PAN').nullable(),
};
const employment = {
  full_name: text(150), email, category_id: id, department_id: id, designation_id: id, branch_id: optId,
  work_days: weekdays.nullish(), working_hours: z.preprocess((v) => (v === '' ? null : v), z.coerce.number().min(0.5).max(24).nullish()),
  joining_date: date, end_date: optDate, probation_end_date: optDate, onboarding_mode: z.enum(['esign', 'manual']),
  additional_info: optText(5000), policy_overrides: policyOverrideSchema.nullish(), manager_ids: z.array(id).max(10), team_lead_ids: z.array(id).max(10),
};
const optional = (shape) => Object.fromEntries(Object.entries(shape).map(([k, s]) => [k, s.optional()]));
const createSchema = z.object({
  ...employment, onboarding_mode: employment.onboarding_mode.default('esign'), manager_ids: employment.manager_ids.default([]), team_lead_ids: employment.team_lead_ids.default([]),
  phone, address: optText(1000), photo_file_id: optId, employee_code: optText(40), shift_id: optId, compensation: compensationSchema.optional(), activate: z.boolean().default(false),
}).refine(...endAfterStart('joining_date', 'end_date'));
const updateSchema = z.object({ ...optional(employment), ...optional(personal), reason: optText(1000) });
const selfSchema = z.object(optional(personal)).strict();

export const employeesRouter = Router();

const listQuery = z.object({
  ...paging, search: optText(100), status: z.enum(['pre_joining', 'active', 'on_notice', 'exited', 'current']).optional().or(z.literal('')),
  category_id: optId, department_id: optId, supervisor_id: optId,
});

/** HR sees everyone; a manager sees their team. */
employeesRouter.get('/', person, validate(listQuery, 'query'), async (req, res) => {
  const q = req.validatedQuery;
  const where = ['1 = 1'];
  const args = [];
  if (!isHr(req)) where.push('e.id IN (?)') && args.push(req.teamIds.length ? req.teamIds : [0]);
  if (q.search) where.push('(e.full_name LIKE ? OR e.email LIKE ? OR e.employee_code LIKE ?)') && args.push(...Array(3).fill(likePattern(q.search)));
  if (q.status === 'current') where.push("e.status <> 'exited'");
  else if (q.status) where.push('e.status = ?') && args.push(q.status);
  if (q.category_id) where.push('e.category_id = ?') && args.push(q.category_id);
  if (q.department_id) where.push('e.department_id = ?') && args.push(q.department_id);
  if (q.supervisor_id) where.push('EXISTS (SELECT 1 FROM reporting_assignments r WHERE r.employee_id = e.id AND r.supervisor_id = ? AND r.end_date IS NULL)') && args.push(q.supervisor_id);
  const [{ total }] = await query(`SELECT COUNT(*) AS total FROM employees e WHERE ${where.join(' AND ')}`, args);
  const rows = await query(`${EMPLOYEE_SELECT} WHERE ${where.join(' AND ')} ORDER BY e.status = 'exited', e.full_name LIMIT ? OFFSET ?`, [...args, q.pageSize, (q.page - 1) * q.pageSize]);
  res.json({ data: rows.map((e) => summary(e)), total: Number(total) });
});

const summary = (e) => ({
  id: Number(e.id), employee_code: e.employee_code, full_name: e.full_name, email: e.email, phone: e.phone, photo_file_id: e.photo_file_id, status: e.status,
  category_id: e.category_id, category: e.category_name, is_intern: Boolean(e.is_intern), department_id: e.department_id, department: e.department_name,
  designation_id: e.designation_id, designation: e.designation_name, branch_id: e.branch_id, location: e.branch_name,
  joining_date: e.joining_date, end_date: e.end_date, work_days: e.work_days, working_hours: e.working_hours === null ? null : Number(e.working_hours),
});

/** Names for pickers. HR only: it lists everyone. */
employeesRouter.get('/options', requireHr, async (_req, res) => {
  res.json({ data: await query("SELECT id, full_name, employee_code, category_id, designation_id FROM employees WHERE status <> 'exited' ORDER BY full_name") });
});

employeesRouter.post('/', requireHr, validate(createSchema), async (req, res) => {
  const employeeId = await createEmployee(req.body, req);
  const invitation = req.body.activate ? await activateAccount(employeeId, req) : null;
  res.status(201).json({ data: { ...summary(await getEmployee(employeeId)), invitation_sent: invitation?.sent ?? null } });
});

// --- Excel --------------------------------------------------------------------
const COLUMNS = [
  ['employee_code', 'Employee ID'], ['full_name', 'Full name'], ['email', 'Email'], ['phone', 'Phone'], ['category', 'Category'], ['department', 'Department'], ['designation', 'Designation'],
  ['location', 'Location'], ['joining_date', 'Joining date'], ['end_date', 'End date'], ['manager', 'Manager email'], ['team_lead', 'Team Lead email'], ['shift', 'Shift'], ['address', 'Address'],
].map(([key, label]) => ({ key, label }));
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

employeesRouter.get('/export', requireHr, async (req, res) => {
  const blankSheet = req.query.template === '1';
  const rows = blankSheet ? [] : await query(`${EMPLOYEE_SELECT} ORDER BY e.id`);
  const supervisors = blankSheet ? [] : await query('SELECT r.employee_id, r.kind, s.email FROM reporting_assignments r JOIN employees s ON s.id = r.supervisor_id WHERE r.end_date IS NULL');
  const who = (e, kind) => supervisors.filter((s) => s.employee_id === e.id && s.kind === kind).map((s) => s.email).join(', ');
  const buffer = await toXlsx(blankSheet ? COLUMNS : [...COLUMNS, { key: 'status', label: 'Status' }], rows.map((e) => ({ ...summary(e), address: e.address, manager: who(e, 'manager'), team_lead: who(e, 'team_lead') })));
  if (!blankSheet) await audit(req, { action: 'employee.exported', entity: 'employee', after: { count: rows.length } });
  sendBuffer(res, { buffer, name: blankSheet ? 'employee-import.xlsx' : `employees-${today()}.xlsx`, mime: XLSX });
});

/** All rows are checked first; people are created only if every row is valid. */
employeesRouter.post('/import', requireHr, singleUpload, async (req, res) => {
  if (!req.file) throw badRequest('Choose an Excel file');
  let rows;
  try {
    rows = await fromXlsx(req.file.buffer);
  } catch {
    throw badRequest('This is not a readable .xlsx file');
  }
  if (!rows.length || rows.length > 500) throw badRequest(rows.length ? 'Import at most 500 people at a time' : 'The first sheet has no rows');
  const names = async (table) => new Map((await query(`SELECT id, name FROM ${table} WHERE is_archived = 0`)).map((r) => [r.name.toLowerCase(), Number(r.id)]));
  const [categories, departments, designations, branches, shifts] = await Promise.all(['employment_categories', 'departments', 'designations', 'branches', 'shifts'].map(names));
  const people = new Map((await query("SELECT id, email FROM employees WHERE status <> 'exited'")).map((r) => [r.email, Number(r.id)]));
  const errors = [];
  const valid = [];
  const seen = new Set();
  rows.forEach((row, i) => {
    const get = (key) => row[COLUMNS.find((c) => c.key === key).label] || undefined;
    const problems = [];
    const find = (map, key, label, required = true) => {
      const value = get(key);
      if (!value) return required ? void problems.push(`${label} is missing`) : undefined;
      return map.get(value.toLowerCase()) ?? void problems.push(`${label} "${value}" does not exist`);
    };
    const supervisors = (key, label) => (get(key) ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).map((e) => people.get(e) ?? void problems.push(`${label} "${e}" is not a current employee`)).filter(Boolean);
    const parsed = createSchema.safeParse({
      employee_code: get('employee_code'), full_name: get('full_name'), email: get('email'), phone: get('phone'), address: get('address'), joining_date: get('joining_date'), end_date: get('end_date'),
      category_id: find(categories, 'category', 'Category'), department_id: find(departments, 'department', 'Department'), designation_id: find(designations, 'designation', 'Designation'),
      branch_id: find(branches, 'location', 'Location', false), shift_id: find(shifts, 'shift', 'Shift', false), manager_ids: supervisors('manager', 'Manager'), team_lead_ids: supervisors('team_lead', 'Team Lead'),
    });
    if (!parsed.success) problems.push(...parsed.error.issues.filter((x) => !['category_id', 'department_id', 'designation_id'].includes(x.path[0])).map((x) => `${COLUMNS.find((c) => c.key === x.path[0])?.label ?? x.path[0]}: ${x.message}`));
    const address = parsed.data?.email;
    if (address && (seen.has(address) || people.has(address))) problems.push(`${address} is already used`);
    seen.add(address);
    if (problems.length) errors.push({ row: i + 2, problems });
    else valid.push(parsed.data);
  });
  if (errors.length || req.body.dry_run === 'true') return res.status(errors.length ? 422 : 200).json({ ...(errors.length ? { error: { code: 'IMPORT_INVALID', message: `${errors.length} row(s) need fixing. Nobody was added.` } } : {}), data: { valid: valid.length, errors } });
  await withTransaction(async (conn) => {
    for (const p of valid) await createEmployee(p, req, conn);
  });
  res.status(201).json({ data: { created: valid.length, errors: [] } });
});

// --- Own profile ------------------------------------------------------------------
employeesRouter.get('/me', self, async (req, res) => res.json({ data: await profile(req, req.employee.id, 'self') }));
employeesRouter.put('/me', self, requireFeature('self_service'), validate(selfSchema), async (req, res) => {
  await updateEmployee(req.employee.id, req.body, req);
  res.json({ data: await profile(req, req.employee.id, 'self') });
});

const byId = validate(idParam, 'params');
employeesRouter.get('/:id', person, byId, async (req, res) => res.json({ data: await profile(req, req.params.id, relationTo(req, req.params.id)) }));
employeesRouter.put('/:id', requireHr, byId, validate(updateSchema), async (req, res) => {
  await updateEmployee(req.params.id, req.body, req);
  res.json({ data: await profile(req, req.params.id, 'hr') });
});

/** What each viewer gets. Managers get work information only: no pay, bank, PAN, address or agreements. */
async function profile(req, employeeId, relation) {
  const e = await getEmployee(employeeId);
  const supervisors = await supervisorsOf(employeeId);
  const names = (kind) => supervisors.filter((s) => s.kind === kind).map((s) => ({ id: Number(s.id), full_name: s.full_name }));
  const rows = (table) => query(`SELECT * FROM ${table} WHERE employee_id = ? ORDER BY id`, [employeeId]);
  const [skills, shifts, team] = await Promise.all([
    rows('employee_skills'),
    query('SELECT a.id, a.start_date, a.end_date, a.is_temporary, s.id AS shift_id, s.name, s.start_time, s.end_time FROM shift_assignments a JOIN shifts s ON s.id = a.shift_id WHERE a.employee_id = ? ORDER BY a.start_date DESC, a.id DESC', [employeeId]),
    query("SELECT e.id, e.full_name FROM reporting_assignments r JOIN employees e ON e.id = r.employee_id WHERE r.supervisor_id = ? AND r.end_date IS NULL AND e.status <> 'exited'", [employeeId]),
  ]);
  const base = {
    ...summary(e), relation, probation_end_date: e.probation_end_date, probation_confirmed_on: e.probation_confirmed_on, exit_date: e.exit_date,
    managers: names('manager'), team_leads: names('team_lead'), team, skills, shifts,
  };
  if (relation === 'team') return base;
  const [contacts, education, history, tasks, compensation, account] = await Promise.all([
    rows('employee_emergency_contacts'), rows('employee_education'),
    query('SELECT id, kind, effective_from, terms, reason, created_at FROM employment_records WHERE employee_id = ? ORDER BY id DESC', [employeeId]),
    rows('onboarding_tasks'), listCompensation(employeeId), findRow('users', e.user_id ?? 0),
  ]);
  const { bank, pan } = privateDetails(e);
  const full = {
    ...base, date_of_birth: e.date_of_birth, gender: e.gender, address: e.address, emergency_contacts: contacts, education, employment_history: history,
    compensation: relation === 'hr' ? compensation : compensation.filter((c) => c.status !== 'suspended').map(({ reason: _r, created_by: _c, ...c }) => c),
    current_compensation: compensationOn(compensation, today()), bank, pan, missing_profile: await missingProfileParts(employeeId),
  };
  if (relation === 'self') return full;
  return {
    ...full, original_end_date: e.original_end_date, additional_info: e.additional_info, onboarding_mode: e.onboarding_mode, onboarding_completed_at: e.onboarding_completed_at,
    onboarding_tasks: tasks, policy: await policyFor(e), policy_overrides: e.policy_overrides, archived_at: e.archived_at, user_role: account?.role,
    login: account ? { is_active: Boolean(account.is_active), last_login_at: account.last_login_at } : null,
    changes: await query('SELECT id, user_name, action, old_value, new_value, reason, created_at FROM audit_logs WHERE employee_id = ? ORDER BY id DESC LIMIT 100', [employeeId]),
  };
}

// --- Actions -----------------------------------------------------------------------
employeesRouter.post('/:id/activate', requireHr, byId, async (req, res) => res.json({ data: await activateAccount(req.params.id, req) }));

employeesRouter.post('/:id/compensation', requireHr, byId, validate(compensationSchema), async (req, res) => {
  const e = await getEmployee(req.params.id);
  await withTransaction((conn) => addCompensation(e.id, req.body, req, conn));
  res.status(201).json({ data: await listCompensation(e.id) });
});

employeesRouter.post('/:id/shift', requireHr, byId, validate(z.object({ shift_id: id, start_date: date, end_date: optDate, is_temporary: z.boolean().default(false) }).refine((v) => !v.is_temporary || v.end_date, { path: ['end_date'], message: 'A temporary change needs an end date' }).refine(...endAfterStart('start_date', 'end_date'))), async (req, res) => {
  const e = await getEmployee(req.params.id);
  const shift = await findRow('shifts', req.body.shift_id);
  if (!shift || shift.is_archived) throw badRequest('Choose a current shift');
  await insert('shift_assignments', { ...req.body, employee_id: e.id });
  await audit(req, { action: 'shift.assigned', entity: 'shift', id: shift.id, employeeId: e.id, after: { shift: shift.name, ...req.body } });
  res.status(201).json({ ok: true });
});

employeesRouter.post('/:id/confirm-probation', requireHr, byId, validate(z.object({ date })), async (req, res) => {
  const e = await getEmployee(req.params.id);
  if (!e.probation_end_date || e.probation_confirmed_on) throw conflict(e.probation_confirmed_on ? 'Probation is already confirmed' : 'This person has no probation period');
  await updateRow('employees', e.id, { probation_confirmed_on: req.body.date });
  await audit(req, { action: 'probation.confirmed', entity: 'employee', id: e.id, after: req.body });
  res.json({ ok: true });
});

employeesRouter.post('/:id/tasks', requireHr, byId, validate(z.object({ title: text(200) })), async (req, res) => {
  await getEmployee(req.params.id);
  res.status(201).json({ data: { id: await insert('onboarding_tasks', { employee_id: req.params.id, title: req.body.title }) } });
});
employeesRouter.put('/:id/tasks/:taskId', requireHr, validate(z.object({ id, taskId: id }), 'params'), validate(z.object({ done: z.boolean() })), async (req, res) => {
  const task = await findRow('onboarding_tasks', req.params.taskId);
  if (!task || Number(task.employee_id) !== req.params.id) throw notFound();
  await updateRow('onboarding_tasks', task.id, { done_at: req.body.done ? new Date() : null, done_by: req.body.done ? req.user.id : null });
  res.json({ ok: true });
});
employeesRouter.post('/:id/complete-onboarding', requireHr, byId, async (req, res) => {
  const [{ open }] = await query('SELECT COUNT(*) AS open FROM onboarding_tasks WHERE employee_id = ? AND done_at IS NULL', [req.params.id]);
  if (open) throw conflict(`${open} onboarding task(s) are still open`);
  await updateRow('employees', req.params.id, { onboarding_completed_at: new Date() });
  await audit(req, { action: 'onboarding.completed', entity: 'employee', id: req.params.id });
  res.json({ ok: true });
});

/** Onboarding board: everyone whose onboarding is still open. */
employeesRouter.get('/onboarding/open', requireHr, async (_req, res) => {
  const rows = await query(
    `SELECT e.id, e.employee_code, e.full_name, e.joining_date, e.onboarding_mode, e.profile_completed_at, u.is_active AS login_active, u.last_login_at, g.name AS designation,
            (SELECT COUNT(*) FROM onboarding_tasks t WHERE t.employee_id = e.id) AS tasks, (SELECT COUNT(*) FROM onboarding_tasks t WHERE t.employee_id = e.id AND t.done_at IS NOT NULL) AS tasks_done,
            (SELECT COUNT(*) FROM generated_documents x WHERE x.employee_id = e.id AND x.status IN ('draft','approved','signing')) AS documents_open,
            (SELECT COUNT(*) FROM generated_documents x WHERE x.employee_id = e.id AND x.status = 'final') AS documents_done
       FROM employees e LEFT JOIN users u ON u.id = e.user_id JOIN designations g ON g.id = e.designation_id
      WHERE e.onboarding_completed_at IS NULL AND e.status <> 'exited' ORDER BY e.joining_date`,
  );
  res.json({ data: rows.map((r) => ({ ...r, tasks: Number(r.tasks), tasks_done: Number(r.tasks_done), documents_open: Number(r.documents_open), documents_done: Number(r.documents_done) })) });
});
