import { Router } from 'express';
import { query } from '../../db/pool.js';
import { addDays, monthOf, today } from '../../utils/dates.js';
import { first } from '../../utils/sql.js';
import { requireHr, self, supervisor } from './access.js';
import { daySummary, employedOn } from './attendance.js';
import { EMPLOYEE_SELECT, missingProfileParts } from './employees.service.js';
import { isFeatureOn, loadFeatures } from './features.js';
import { balances } from './leave.js';
import { timesheetStatus } from './timesheets.js';

export const dashboardRouter = Router();
const count = async (sql, args = []) => Number((await first(sql, args)).n);

dashboardRouter.get('/hr', requireHr, async (_req, res) => {
  const now = today();
  const soon = addDays(now, 30);
  const current = await query(`${EMPLOYEE_SELECT} WHERE e.status IN ('active','on_notice')`);
  const { stats } = await daySummary(current.filter((e) => employedOn(e, now)), now);
  const pick = "SELECT e.id, e.full_name, e.employee_code,";
  const [interns, onboarding, signing, approvals, exits, tickets, corrections, joining, ending, probation, byDepartment, activity] = await Promise.all([
    current.filter((e) => e.is_intern).length, count("SELECT COUNT(*) AS n FROM employees WHERE onboarding_completed_at IS NULL AND status <> 'exited'"),
    count("SELECT COUNT(*) AS n FROM generated_documents WHERE status = 'signing'"), count("SELECT COUNT(*) AS n FROM approval_requests WHERE status = 'pending'"),
    count("SELECT COUNT(*) AS n FROM employee_exits WHERE status IN ('requested','in_progress')"), count("SELECT COUNT(*) AS n FROM helpdesk_tickets WHERE status = 'open'"), count("SELECT COUNT(*) AS n FROM attendance_corrections WHERE status = 'pending'"),
    query(`${pick} e.joining_date AS date FROM employees e WHERE e.joining_date BETWEEN ? AND ? ORDER BY e.joining_date LIMIT 10`, [now, soon]),
    query(`${pick} e.end_date AS date FROM employees e WHERE e.end_date BETWEEN ? AND ? AND e.status = 'active' ORDER BY e.end_date LIMIT 10`, [now, soon]),
    query(`${pick} e.probation_end_date AS date FROM employees e WHERE e.probation_end_date BETWEEN ? AND ? AND e.probation_confirmed_on IS NULL AND e.status = 'active' ORDER BY e.probation_end_date LIMIT 10`, [now, soon]),
    query("SELECT d.name, COUNT(*) AS n FROM employees e JOIN departments d ON d.id = e.department_id WHERE e.status IN ('active','on_notice') GROUP BY d.id ORDER BY n DESC"),
    query('SELECT a.id, a.action, a.user_name, a.created_at, e.full_name AS employee_name FROM audit_logs a LEFT JOIN employees e ON e.id = a.employee_id ORDER BY a.id DESC LIMIT 10'),
  ]);
  res.json({ data: { date: now, attendance: stats, counts: { people: current.length, interns, onboarding, signing, approvals, exits, tickets, corrections }, joining, ending, probation, by_department: byDepartment.map((d) => ({ ...d, n: Number(d.n) })), activity } });
});

/** The manager's team. Attendance figures come first because that is the daily job. */
dashboardRouter.get('/team', supervisor, async (req, res) => {
  const now = today();
  const ids = req.teamIds.length ? req.teamIds : [0];
  const team = await query(`${EMPLOYEE_SELECT} WHERE e.id IN (?)`, [ids]);
  const { stats } = await daySummary(team.filter((e) => employedOn(e, now)), now);
  const [timesheets, leave, corrections, away] = await Promise.all([
    count("SELECT COUNT(*) AS n FROM timesheets WHERE status = 'submitted' AND employee_id IN (?)", [ids]), count("SELECT COUNT(*) AS n FROM leave_requests WHERE status = 'pending' AND employee_id IN (?)", [ids]), count("SELECT COUNT(*) AS n FROM attendance_corrections WHERE status = 'pending' AND employee_id IN (?)", [ids]),
    query("SELECT e.full_name, l.start_date, l.end_date FROM leave_requests l JOIN employees e ON e.id = l.employee_id WHERE l.status = 'approved' AND l.end_date >= ? AND l.start_date <= ? AND l.employee_id IN (?) ORDER BY l.start_date LIMIT 20", [now, addDays(now, 14), ids]),
  ]);
  res.json({ data: { date: now, attendance: stats, counts: { people: team.length, timesheets, leave, corrections }, away } });
});

dashboardRouter.get('/me', self, async (req, res) => {
  const now = today();
  const features = await loadFeatures();
  const on = (key) => isFeatureOn(features, key, req.employee);
  const [attendance, leave, sheets, documents, goals, training] = await Promise.all([
    first('SELECT status, check_in, check_out FROM attendance_records WHERE employee_id = ? AND work_date = ?', [req.employee.id, now]),
    on('leave') ? balances(req.employee, Number(now.slice(0, 4))) : null, on('timesheets') ? timesheetStatus(req.employee, monthOf(now)) : null,
    query("SELECT g.id, g.title FROM generated_documents g JOIN documents d ON d.id = g.document_id JOIN document_signers s ON s.document_id = d.id WHERE g.employee_id = ? AND g.status = 'signing' AND s.recipient_email = ? AND s.signed_at IS NULL", [req.employee.id, req.user.email]),
    on('performance') ? count("SELECT COUNT(*) AS n FROM employee_goals WHERE employee_id = ? AND status = 'open'", [req.employee.id]) : null,
    on('training') ? count("SELECT COUNT(*) AS n FROM training_assignments WHERE employee_id = ? AND status <> 'completed'", [req.employee.id]) : null,
  ]);
  res.json({ data: {
    date: now, attendance, joining_date: req.employee.joining_date, leave: leave?.filter((b) => b.available !== null) ?? null, goals, training, missing_profile: await missingProfileParts(req.employee.id), to_sign: on('employee_documents') ? documents : [],
    timesheets: sheets && { missing: sheets.periods.filter((p) => p.status === 'missing' && !p.final_outcome).length, due: sheets.periods.filter((p) => ['due', 'draft', 'correction', 'rejected'].includes(p.status) && !p.final_outcome).length },
  } });
});
