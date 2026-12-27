import { withTransaction, query } from '../../db/pool.js';
import { config } from '../../config/index.js';
import * as User from '../../models/User.js';
import { revokeSessions } from '../../middleware/auth.middleware.js';
import { audit, diff } from '../../services/audit.service.js';
import { decrypt, encrypt, randomToken } from '../../services/crypto.service.js';
import { sendTemplate } from '../../services/email.service.js';
import { getSettings } from '../../services/settings.service.js';
import { addDays, formatLong, today } from '../../utils/dates.js';
import { conflict, notFound, unprocessable } from '../../utils/errors.js';
import { findRow, first, insert, updateRow } from '../../utils/sql.js';
import { addCompensation } from './compensation.service.js';
import { claimFile } from './files.js';
import { effectivePolicy } from './policies.js';

export const EMPLOYEE_SELECT = `
  SELECT e.*, c.name AS category_name, c.is_intern, d.name AS department_name, g.name AS designation_name, b.name AS branch_name
    FROM employees e JOIN employment_categories c ON c.id = e.category_id JOIN departments d ON d.id = e.department_id
    JOIN designations g ON g.id = e.designation_id LEFT JOIN branches b ON b.id = e.branch_id`;

export async function getEmployee(id, db) {
  const row = await first(`${EMPLOYEE_SELECT} WHERE e.id = ?`, [id], db);
  if (!row) throw notFound('Employee not found');
  return row;
}

export async function policyFor(employee, db) {
  return effectivePolicy(await findRow('employment_categories', employee.category_id, db), employee);
}

/** Terms as they stand now, with names spelled out, so later master-data changes never rewrite history. */
export async function recordTerms(employeeId, { kind, effectiveFrom, reason, userId }, conn) {
  const e = await getEmployee(employeeId, conn);
  const supervisors = await query(
    'SELECT r.kind, s.full_name FROM reporting_assignments r JOIN employees s ON s.id = r.supervisor_id WHERE r.employee_id = ? AND (r.end_date IS NULL OR r.end_date >= ?)',
    [employeeId, effectiveFrom], conn,
  );
  await insert('employment_records', {
    employee_id: employeeId, kind, effective_from: effectiveFrom, reason, created_by: userId,
    terms: {
      category: e.category_name, department: e.department_name, designation: e.designation_name, location: e.branch_name,
      joining_date: e.joining_date, end_date: e.end_date, working_hours: e.working_hours, status: e.status,
      manager: supervisors.filter((s) => s.kind === 'manager').map((s) => s.full_name), team_lead: supervisors.filter((s) => s.kind === 'team_lead').map((s) => s.full_name),
    },
  }, conn);
}

/** Replace who someone reports to. Old assignments are closed, not deleted. */
async function setSupervisors(employeeId, kind, supervisorIds, conn) {
  const now = today();
  const current = await query('SELECT id, supervisor_id FROM reporting_assignments WHERE employee_id = ? AND kind = ? AND end_date IS NULL', [employeeId, kind], conn);
  const wanted = new Set(supervisorIds.map(Number));
  const have = new Set(current.map((r) => Number(r.supervisor_id)));
  if (wanted.size === have.size && [...wanted].every((id) => have.has(id))) return null;
  for (const id of wanted) {
    if (id === Number(employeeId)) throw unprocessable('Someone cannot report to themselves', [{ path: `${kind}_ids`, message: 'Choose someone else' }]);
    const s = await findRow('employees', id, conn);
    if (!s || s.status === 'exited') throw unprocessable('That supervisor is not a current employee', [{ path: `${kind}_ids`, message: 'Choose a current employee' }]);
  }
  for (const r of current) if (!wanted.has(Number(r.supervisor_id))) await updateRow('reporting_assignments', r.id, { end_date: addDays(now, -1) }, conn);
  for (const id of wanted) if (!have.has(id)) await insert('reporting_assignments', { employee_id: employeeId, supervisor_id: id, kind, start_date: now }, conn);
  return { before: { [`${kind}_ids`]: [...have] }, after: { [`${kind}_ids`]: [...wanted] } };
}

const PLAIN = ['full_name', 'email', 'phone', 'date_of_birth', 'gender', 'address', 'additional_info', 'category_id', 'department_id', 'designation_id', 'branch_id',
  'work_days', 'working_hours', 'joining_date', 'end_date', 'probation_end_date', 'onboarding_mode', 'policy_overrides'];
const TERMS = ['category_id', 'department_id', 'designation_id', 'branch_id', 'joining_date', 'end_date', 'working_hours'];
const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));

export async function createEmployee(data, req, outerConn) {
  const run = async (conn) => {
    const category = await findRow('employment_categories', data.category_id, conn);
    if (!category) throw unprocessable('Choose an employment category', [{ path: 'category_id', message: 'Required' }]);
    const policy = effectivePolicy(category, data);
    if (await first('SELECT id FROM employees WHERE email = ?', [data.email], conn)) throw conflict('Someone with this email is already an employee', [{ path: 'email', message: 'Already in use' }]);
    // An existing login (e.g. an HR user who is also staff) is linked; otherwise a switched-off login is made until HR activates it.
    const existing = await first('SELECT id FROM users WHERE email = ?', [data.email], conn);
    const userId = existing ? Number(existing.id) : await User.create({ name: data.full_name, email: data.email, role: 'employee', isActive: false }, conn);
    const id = await insert('employees', {
      ...pick(data, PLAIN), employee_code: `tmp-${randomToken(12)}`, user_id: userId, original_end_date: data.end_date ?? null, created_by: req.user.id,
      status: data.joining_date <= today() ? 'active' : 'pre_joining',
      probation_end_date: data.probation_end_date ?? (policy.probation_days ? addDays(data.joining_date, policy.probation_days) : null),
    }, conn);
    const { employee_code_prefix: prefix } = await getSettings('company');
    await updateRow('employees', id, { employee_code: data.employee_code || `${prefix}-${String(id).padStart(4, '0')}`, photo_file_id: await claimFile(req, data.photo_file_id, 'photo', id, conn) }, conn);
    await setSupervisors(id, 'manager', data.manager_ids ?? [], conn);
    await setSupervisors(id, 'team_lead', data.team_lead_ids ?? [], conn);
    if (data.shift_id) await insert('shift_assignments', { employee_id: id, shift_id: data.shift_id, start_date: data.joining_date }, conn);
    for (const title of policy.joining_tasks) await insert('onboarding_tasks', { employee_id: id, title }, conn);
    if (data.compensation) await addCompensation(id, { ...data.compensation, effective_from: data.compensation.effective_from ?? data.joining_date, reason: 'On joining' }, req, conn);
    await recordTerms(id, { kind: 'joining', effectiveFrom: data.joining_date, userId: req.user.id }, conn);
    await audit(req, { action: 'employee.created', entity: 'employee', id, after: pick(data, PLAIN) }, conn);
    return id;
  };
  return outerConn ? run(outerConn) : withTransaction(run);
}

export async function updateEmployee(id, data, req) {
  await withTransaction(async (conn) => {
    const before = await findRow('employees', id, conn, { lock: true });
    if (!before) throw notFound('Employee not found');
    const patch = pick(data, PLAIN);
    if (patch.end_date && patch.end_date < (patch.joining_date ?? before.joining_date)) throw unprocessable('Check the dates', [{ path: 'end_date', message: 'Before the joining date' }]);
    const changes = diff(before, patch) ?? { before: {}, after: {} };
    if (changes.after.email) {
      if (await first('SELECT id FROM users WHERE email = ? AND id <> ?', [patch.email, before.user_id], conn)) throw conflict('Someone else uses this email', [{ path: 'email', message: 'Already in use' }]);
      if (await first("SELECT s.id FROM document_signers s JOIN documents d ON d.id = s.document_id WHERE s.recipient_email = ? AND d.document_status IN ('sending','awaiting_signature','partially_signed') LIMIT 1", [before.email], conn)) {
        throw conflict('A document is waiting for a signature at the current email address. Recall it or wait until it is signed.');
      }
    }
    if (before.user_id && (changes.after.email || changes.after.full_name)) await updateRow('users', before.user_id, { email: patch.email, name: patch.full_name }, conn);
    if (changes.after.joining_date && before.status !== 'exited' && before.status !== 'on_notice') patch.status = patch.joining_date <= today() ? 'active' : 'pre_joining';
    if (data.photo_file_id !== undefined) patch.photo_file_id = await claimFile(req, data.photo_file_id, 'photo', id, conn);
    if (data.bank !== undefined) {
      patch.bank_encrypted = data.bank ? encrypt(JSON.stringify(data.bank)) : null;
      changes.after.bank_details = 'changed';
    }
    if (data.pan !== undefined) {
      patch.pan_encrypted = data.pan ? encrypt(data.pan) : null;
      changes.after.pan = 'changed';
    }
    await updateRow('employees', id, patch, conn);
    for (const kind of ['manager', 'team_lead']) {
      const moved = data[`${kind}_ids`] ? await setSupervisors(id, kind, data[`${kind}_ids`], conn) : null;
      if (moved) Object.assign(changes.before, moved.before) && Object.assign(changes.after, moved.after);
    }
    for (const [key, name] of [['emergency_contacts', 'employee_emergency_contacts'], ['education', 'employee_education'], ['skills', 'employee_skills']]) {
      if (data[key] === undefined) continue;
      changes.before[key] = (await query(`SELECT * FROM ${name} WHERE employee_id = ?`, [id], conn)).map(({ id: _i, employee_id: _e, created_at: _c, updated_at: _u, ...r }) => r);
      await query(`DELETE FROM ${name} WHERE employee_id = ?`, [id], conn);
      for (const row of data[key]) await insert(name, { ...row, employee_id: id }, conn);
      changes.after[key] = data[key];
    }
    if (!Object.keys(changes.after).length) return;
    if ([...TERMS, 'manager_ids', 'team_lead_ids'].some((k) => k in changes.after)) {
      await recordTerms(id, { kind: 'change', effectiveFrom: today(), reason: data.reason, userId: req.user.id }, conn);
    }
    await audit(req, { action: 'employee.updated', entity: 'employee', id, ...changes, reason: data.reason }, conn);
  });
  await checkProfileComplete(id);
}

/** Marks the profile complete once the employee has given everything HR needs. */
export async function checkProfileComplete(id) {
  const missing = await missingProfileParts(id);
  await query('UPDATE employees SET profile_completed_at = ? WHERE id = ? AND (profile_completed_at IS NULL) = ?', [missing.length ? null : new Date(), id, missing.length ? 0 : 1]);
}

export async function missingProfileParts(id) {
  const e = await findRow('employees', id);
  const [counts] = await query('SELECT (SELECT COUNT(*) FROM employee_emergency_contacts WHERE employee_id = ?) AS contacts, (SELECT COUNT(*) FROM employee_education WHERE employee_id = ?) AS education', [id, id]);
  return [!e.date_of_birth && 'date of birth', !e.address && 'address', !counts.contacts && 'emergency contact', !counts.education && 'education', !e.bank_encrypted && 'bank details'].filter(Boolean);
}

/** Switch on the login and email an invitation. Allowed before the joining date. */
export async function activateAccount(id, req) {
  const e = await getEmployee(id);
  if (e.status === 'exited') throw conflict('This person has left');
  await updateRow('users', e.user_id, { is_active: 1 });
  await audit(req, { action: 'account.activated', entity: 'employee', id });
  const { name: company } = await getSettings('company');
  return sendTemplate('account_invitation', {
    to: e.email, employeeId: id, link: `${config.frontendUrl}/login`, linkLabel: 'Sign in',
    vars: { name: e.full_name, employee_id: e.employee_code, designation: e.designation_name, joining_date: formatLong(e.joining_date), company_name: company },
  });
}

export async function endAccess(employee, req, conn) {
  if (!employee.user_id) return;
  await query("UPDATE users SET is_active = 0 WHERE id = ? AND role = 'employee'", [employee.user_id], conn);
  await revokeSessions(employee.user_id);
  await audit(req, { action: 'account.deactivated', entity: 'employee', id: employee.id }, conn);
}

export function privateDetails(e) {
  const pan = e.pan_encrypted ? decrypt(e.pan_encrypted) : null;
  return { bank: e.bank_encrypted ? JSON.parse(decrypt(e.bank_encrypted)) : null, pan };
}
