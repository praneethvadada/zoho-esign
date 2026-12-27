/** Reports for HR: each is a list of columns and a function returning rows, so screen and exports always match. */
import { Router } from 'express';
import { z } from 'zod';
import { query } from '../../db/pool.js';
import { validate } from '../../middleware/validate.middleware.js';
import { audit } from '../../services/audit.service.js';
import { getSettings } from '../../services/settings.service.js';
import { dateRange, minDate, monthEnd, monthOf, monthStart, today } from '../../utils/dates.js';
import { toCsv, toXlsx } from '../../utils/spreadsheet.js';
import { requireHr } from './access.js';
import { calendars, employedOn } from './attendance.js';
import { EMPLOYEE_SELECT } from './employees.service.js';
import { featureOff, featureOn } from './features.js';
import { sendBuffer } from './files.js';
import { balances } from './leave.js';
import { renderTable } from './pdf.js';
import { month as monthSchema, optDate, optId } from './schemas.js';
import { timesheetStatus } from './timesheets.js';

const cols = (spec) => spec.split('|').map((c) => c.split(':')).map(([key, label]) => ({ key, label }));
const PERSON = 'employee_code:Employee ID|full_name:Name|department:Department';
const people = async (f, { current = false } = {}) => query(
  `${EMPLOYEE_SELECT} WHERE e.joining_date <= ? AND (e.exit_date IS NULL OR e.exit_date >= ?) ${current ? "AND e.status <> 'exited'" : ''} ${f.department_id ? 'AND e.department_id = ?' : ''} ORDER BY e.full_name`,
  [f.to, f.from, ...(f.department_id ? [f.department_id] : [])]);
const who = (e) => ({ employee_code: e.employee_code, full_name: e.full_name, department: e.department_name });
const dept = (f, prefix = 'WHERE') => (f.department_id ? [`${prefix} e.department_id = ?`, [f.department_id]] : ['', []]);
/** A list joined to employees `e` and departments `d`. */
async function list(select, from, where, args, f, order) {
  const [extra, more] = dept(f, 'AND');
  return query(`SELECT e.employee_code, e.full_name, d.name AS department, ${select} FROM ${from} JOIN employees e ON e.id = x.employee_id JOIN departments d ON d.id = e.department_id WHERE ${where} ${extra} ORDER BY ${order}`, [...args, ...more]);
}
const nums = (rows, ...keys) => rows.map((r) => ({ ...r, ...Object.fromEntries(keys.map((k) => [k, Number(r[k] ?? 0)])) }));
const joined = (where) => async (f) => (await query(`${EMPLOYEE_SELECT} WHERE ${where} ${dept(f, 'AND')[0]} ORDER BY e.full_name`, [...(where.includes('?') ? [f.from, f.to] : []), ...dept(f)[1]]))
  .map((e) => ({ ...e, ...who(e), category: e.category_name, designation: e.designation_name }));

const REPORTS = {
  employees: { name: 'Employee list', columns: cols(`${PERSON}|designation:Designation|category:Category|email:Email|phone:Phone|joining_date:Joined|end_date:End date|status:Status`), rows: joined('1 = 1') },
  joiners: { name: 'New joiners', columns: cols(`${PERSON}|designation:Designation|category:Category|joining_date:Joined|status:Status`), rows: joined('e.joining_date BETWEEN ? AND ?') },
  ending: { name: 'Engagements ending', columns: cols(`${PERSON}|category:Category|joining_date:Joined|end_date:End date|status:Status`), rows: joined("e.end_date BETWEEN ? AND ? AND e.status <> 'exited'") },
  probation: { name: 'Probation', columns: cols(`${PERSON}|designation:Designation|joining_date:Joined|probation_end_date:Probation ends|probation_confirmed_on:Confirmed`), rows: joined("e.probation_end_date BETWEEN ? AND ? AND e.status <> 'exited'") },
  headcount: {
    name: 'Headcount', columns: cols('department:Department|category:Category|people:People'),
    rows: async (f) => nums(await query(`SELECT d.name AS department, c.name AS category, COUNT(*) AS people FROM employees e JOIN departments d ON d.id = e.department_id JOIN employment_categories c ON c.id = e.category_id WHERE e.status <> 'exited' ${dept(f, 'AND')[0]} GROUP BY d.id, c.id ORDER BY d.name, c.name`, dept(f)[1]), 'people'),
  },
  attendance: {
    name: 'Attendance summary', columns: cols(`${PERSON}|working:Working days|present:Present|wfh:Work from home|half_day:Half days|leave:Leave|absent:Absent|unmarked:Not marked|percent:Attendance %`),
    async rows(f) {
      const staff = await people(f);
      if (!staff.length) return [];
      const until = minDate(f.to, today());
      const dayType = await calendars(staff, f.from, f.to);
      const records = new Map((await query('SELECT employee_id, work_date, status FROM attendance_records WHERE work_date BETWEEN ? AND ? AND employee_id IN (?)', [f.from, until, staff.map((e) => e.id)])).map((r) => [`${r.employee_id}:${r.work_date}`, r.status]));
      return staff.map((e) => {
        const n = { working: 0, present: 0, wfh: 0, half_day: 0, leave: 0, absent: 0, unmarked: 0 };
        for (const d of f.from <= until ? dateRange(f.from, until) : []) {
          if (!employedOn(e, d)) continue;
          const status = records.get(`${e.id}:${d}`);
          const working = dayType(e.id, d) === 'working';
          if (working) n.working++;
          const key = status === 'comp_off' ? 'leave' : status;
          if (key in n) n[key]++;
          else if (working && !status) n.unmarked++;
        }
        return { ...who(e), ...n, percent: n.working ? Math.round(((n.present + n.wfh + n.half_day / 2) / n.working) * 100) : null };
      });
    },
  },
  timesheets: {
    name: 'Timesheet summary', feature: 'timesheets', monthly: true, columns: cols(`${PERSON}|expected:Expected|approved:Approved|waiting:To review|missing:Missing|late:Late|hours:Approved hours`),
    async rows(f) {
      const out = [];
      for (const e of await people(f)) {
        const { periods } = await timesheetStatus(e, f.month);
        const good = periods.filter((p) => p.status === 'approved' || p.final_outcome === 'accepted');
        out.push({ ...who(e), expected: periods.filter((p) => p.status !== 'upcoming').length, approved: good.length, waiting: periods.filter((p) => p.status === 'submitted').length, missing: periods.filter((p) => p.status === 'missing' && !p.final_outcome).length, late: periods.filter((p) => p.late).length, hours: good.reduce((n, p) => n + p.total_hours, 0) });
      }
      return out;
    },
  },
  leave: { name: 'Leave taken', feature: 'leave', columns: cols(`${PERSON}|type:Type|start_date:From|end_date:To|days:Days|status:Status|reason:Reason`), rows: async (f) => nums(await list('t.name AS type, x.start_date, x.end_date, x.days, x.status, x.reason', 'leave_requests x JOIN leave_types t ON t.id = x.leave_type_id', 'x.start_date <= ? AND x.end_date >= ?', [f.to, f.from], f, 'x.start_date'), 'days') },
  leave_balances: {
    name: 'Leave balances', feature: 'leave', columns: cols(`${PERSON}|type:Type|earned:Earned|used:Used|pending:Pending|available:Available`),
    async rows(f) {
      const out = [];
      for (const e of await people({ ...f, from: today(), to: today() }, { current: true })) for (const b of await balances(e, Number(today().slice(0, 4)))) if (b.earned !== null) out.push({ ...who(e), type: b.name, ...b });
      return out;
    },
  },
  payroll: { name: 'Payroll register', feature: 'payroll', monthly: true, columns: cols(`${PERSON}|gross:Gross|deductions:Deductions|net:Net|held:On hold|paid_on:Paid on|payment_reference:Reference|run_status:Payroll status`), rows: async (f) => nums(await list("x.gross, x.deductions, x.net, IF(x.is_held, 'Yes', '') AS held, x.paid_on, x.payment_reference, r.status AS run_status", 'payroll_entries x JOIN payroll_runs r ON r.id = x.run_id', 'r.month = ?', [f.month], f, 'e.full_name'), 'gross', 'deductions', 'net') },
  compensation: { name: 'Salary and stipend changes', columns: cols(`${PERSON}|comp_type:Type|amount:Amount|frequency:Paid|effective_from:From|effective_to:To|status:Status|reason:Reason`), rows: async (f) => nums(await list('x.comp_type, x.amount, x.frequency, x.effective_from, x.effective_to, x.status, x.reason', 'compensation_records x', 'x.effective_from BETWEEN ? AND ?', [f.from, f.to], f, 'x.effective_from'), 'amount') },
  reimbursements: { name: 'Reimbursements', feature: 'reimbursements', columns: cols(`${PERSON}|category:Category|expense_date:Date|amount:Amount|status:Status|paid_on:Paid on|description:Description`), rows: async (f) => nums(await list('x.category, x.expense_date, x.amount, x.status, x.paid_on, x.description', 'expense_claims x', 'x.expense_date BETWEEN ? AND ?', [f.from, f.to], f, 'x.expense_date'), 'amount') },
  documents: { name: 'Documents', columns: cols(`${PERSON}|title:Document|type:Type|status:Status|signing_status:Signing|created_at:Created|finalised_at:Finished|expires_on:Expires`), rows: (f) => list('x.title, t.name AS type, x.status, s.document_status AS signing_status, x.created_at, x.finalised_at, x.expires_on', 'generated_documents x JOIN document_types t ON t.id = x.type_id LEFT JOIN documents s ON s.id = x.document_id', 'DATE(x.created_at) BETWEEN ? AND ?', [f.from, f.to], f, 'x.id') },
  pending_signatures: { name: 'Waiting for signature', columns: cols(`${PERSON}|title:Document|signing_status:Signing|sent_at:Sent|expires_at:Expires`), rows: (f) => list('x.title, s.document_status AS signing_status, s.sent_at, s.expires_at', 'generated_documents x JOIN documents s ON s.id = x.document_id', "x.status = 'signing'", [], f, 's.sent_at') },
  extensions: { name: 'Extensions', columns: cols(`${PERSON}|previous_end_date:Previous end|new_end_date:New end|effective_date:From|status:Status|reason:Reason`), rows: (f) => list('x.previous_end_date, x.new_end_date, x.effective_date, x.status, x.reason', 'employment_extensions x', 'x.effective_date BETWEEN ? AND ?', [f.from, f.to], f, 'x.effective_date') },
  exits: { name: 'Exits', feature: 'exit_management', columns: cols(`${PERSON}|kind:Type|reason:Reason|notice_date:Notice|last_working_date:Last day|status:Status`), rows: (f) => list('x.kind, x.reason, x.notice_date, x.last_working_date, x.status', 'employee_exits x', 'x.last_working_date BETWEEN ? AND ?', [f.from, f.to], f, 'x.last_working_date') },
  performance: { name: 'Performance reviews', feature: 'performance', columns: cols(`${PERSON}|period_label:Period|period_type:Type|status:Status|rating:Rating|promotion:Promotion|increment:Increment`), rows: (f) => list("x.period_label, x.period_type, x.status, x.rating, IF(x.recommend_promotion, 'Yes', '') AS promotion, IF(x.recommend_increment, 'Yes', '') AS increment", 'performance_reviews x', 'DATE(x.created_at) BETWEEN ? AND ?', [f.from, f.to], f, 'x.id') },
  training: { name: 'Training', feature: 'training', columns: cols(`${PERSON}|title:Training|status:Status|score:Score|due_date:Due|completed_at:Completed|certificate_expires_on:Certificate expires`), rows: (f) => list('p.title, x.status, x.score, x.due_date, x.completed_at, x.certificate_expires_on', 'training_assignments x JOIN training_programs p ON p.id = x.program_id', 'DATE(x.created_at) BETWEEN ? AND ?', [f.from, f.to], f, 'x.id') },
  assets: { name: 'Assets', feature: 'assets', columns: cols('asset_tag:Tag|name:Asset|category:Category|status:Status|item_condition:Condition|holder:Held by|assigned_on:Since|warranty_until:Warranty until'), rows: (f) => query(`SELECT a.*, e.full_name AS holder, x.assigned_on FROM assets a LEFT JOIN asset_assignments x ON x.asset_id = a.id AND x.returned_on IS NULL LEFT JOIN employees e ON e.id = x.employee_id ${dept(f)[0]} ORDER BY a.asset_tag`, dept(f)[1]) },
};

export const reportsRouter = Router();
reportsRouter.use(requireHr);
reportsRouter.get('/', async (_req, res) => {
  const out = [];
  for (const [key, r] of Object.entries(REPORTS)) if (!r.feature || (await featureOn(r.feature))) out.push({ key, name: r.name, monthly: Boolean(r.monthly) });
  res.json({ data: out });
});
reportsRouter.get('/:key', validate(z.object({ key: z.enum(Object.keys(REPORTS)) }), 'params'), validate(z.object({ month: monthSchema.optional(), from: optDate, to: optDate, department_id: optId, format: z.enum(['json', 'xlsx', 'csv', 'pdf']).default('json') }), 'query'), async (req, res) => {
  const report = REPORTS[req.params.key];
  if (report.feature && !(await featureOn(report.feature))) throw featureOff(report.feature);
  const q = req.validatedQuery;
  const month = q.month ?? monthOf(q.from ?? today());
  const filter = { month, from: report.monthly ? monthStart(month) : (q.from ?? monthStart(month)), to: report.monthly ? monthEnd(month) : (q.to ?? monthEnd(month)), department_id: q.department_id };
  const all = await report.rows(filter);
  const rows = all.map((r) => Object.fromEntries(report.columns.map((c) => [c.key, r[c.key] ?? null])));
  if (q.format === 'json') return res.json({ data: { name: report.name, columns: report.columns, rows, from: filter.from, to: filter.to } });
  await audit(req, { action: 'report.exported', entity: 'report', after: { report: report.name, format: q.format, from: filter.from, to: filter.to, rows: rows.length } });
  const title = `${report.name}, ${filter.from} to ${filter.to}`;
  const make = { xlsx: () => toXlsx(report.columns, rows), csv: () => toCsv(report.columns, rows), pdf: async () => renderTable({ company: await getSettings('company'), title, columns: report.columns, rows }) };
  const mime = { xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv: 'text/csv; charset=utf-8', pdf: 'application/pdf' };
  return sendBuffer(res, { buffer: await make[q.format](), name: `${title}.${q.format}`, mime: mime[q.format] });
});
