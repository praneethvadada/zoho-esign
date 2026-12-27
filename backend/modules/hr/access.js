/**
 * Who may see and do what with employee records.
 * - HR and administrators: every employee.
 * - Managers and Team Leads: ordinary employees with people assigned to them.
 *   They get team actions for exactly those people, and never compensation,
 *   bank details or agreements.
 * - Everyone: their own record.
 */
import { hasPermission } from '../../config/permissions.js';
import { query } from '../../db/pool.js';
import { authenticate, authorize } from '../../middleware/auth.middleware.js';
import { forbidden, notFound } from '../../utils/errors.js';
import { today } from '../../utils/dates.js';
import { first } from '../../utils/sql.js';

export const isHr = (req) => hasPermission(req.user, 'hr:manage');
export const requireHr = [authenticate, authorize('hr:manage')];

export async function teamIdsOf(supervisorId, date = today()) {
  const rows = await query(
    `SELECT DISTINCT r.employee_id FROM reporting_assignments r JOIN employees e ON e.id = r.employee_id
      WHERE r.supervisor_id = ? AND r.start_date <= ? AND (r.end_date IS NULL OR r.end_date >= ?) AND e.status <> 'exited'`,
    [supervisorId, date, date],
  );
  return rows.map((r) => Number(r.employee_id));
}

/** Logged in, with req.employee (or null, e.g. for an administrator who is not on staff) and req.teamIds. */
export const person = [
  authenticate,
  async (req, _res, next) => {
    req.employee ??= await first('SELECT * FROM employees WHERE user_id = ?', [req.user.id]);
    req.teamIds ??= req.employee ? await teamIdsOf(req.employee.id) : [];
    next();
  },
];

/** For pages about the logged-in person's own records. */
export const self = [
  ...person,
  (req, _res, next) => next(req.employee ? undefined : forbidden('Your account has no employee record')),
];

/** For managers and Team Leads (and HR). Feature eligibility rules are about the employee's own use, not team work. */
export const supervisor = [
  ...person,
  (req, _res, next) => {
    req.teamRoute = true;
    next(isHr(req) || req.teamIds.length ? undefined : forbidden('You have no team assigned'));
  },
];

/** How the user relates to an employee: 'hr' | 'team' | 'self'. Anyone else gets 404. */
export function relationTo(req, employeeId, allowed = ['hr', 'team', 'self']) {
  const id = Number(employeeId);
  if (allowed.includes('hr') && isHr(req)) return 'hr';
  if (allowed.includes('team') && req.teamIds?.includes(id)) return 'team';
  if (allowed.includes('self') && Number(req.employee?.id) === id) return 'self';
  throw notFound('Employee not found');
}

export async function supervisorsOf(employeeId, date = today()) {
  return query(
    `SELECT r.kind, s.id, s.full_name, s.user_id, s.email FROM reporting_assignments r JOIN employees s ON s.id = r.supervisor_id
      WHERE r.employee_id = ? AND r.start_date <= ? AND (r.end_date IS NULL OR r.end_date >= ?) AND s.status <> 'exited' ORDER BY r.kind`,
    [employeeId, date, date],
  );
}
