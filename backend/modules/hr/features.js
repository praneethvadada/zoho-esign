/**
 * Feature configuration. One switch per feature: when it is on, it appears for
 * everyone who is authorised and eligible; when it is off, its menu, actions
 * and API stop working for everybody, and its records are kept.
 */
import { hasPermission } from '../../config/permissions.js';
import { query } from '../../db/pool.js';
import { AppError } from '../../utils/errors.js';

export const FEATURES = Object.freeze({
  attendance_login: { name: 'Employee attendance login', hint: 'Employees check in and out themselves. When off, managers and HR still mark attendance and employees still see their records.', off: true },
  manager_attendance: { name: 'Manager attendance marking', hint: 'Managers and Team Leads mark attendance for their team.' },
  timesheets: { name: 'Timesheet management', hint: 'Employees submit timesheets.' },
  timesheet_approval: { name: 'Timesheet approval', hint: 'Managers review timesheets. When off, submitted timesheets are accepted automatically.' },
  leave: { name: 'Leave management', hint: 'Leave requests, balances and approvals.' },
  payroll: { name: 'Payroll', hint: 'Monthly payroll and payslips.' },
  stipend: { name: 'Stipend management', hint: 'Allow stipends to be set for interns.' },
  employee_documents: { name: 'Employee document access', hint: 'Employees see, sign and download their own documents.' },
  zoho_sign: { name: 'Zoho Sign integration', hint: 'Send documents for signature. Documents already sent continue to update.' },
  performance: { name: 'Performance management', hint: 'Goals, reviews and feedback.' },
  training: { name: 'Training', hint: 'Training programs, assessments and certifications.' },
  assets: { name: 'Asset management', hint: 'Company equipment and who has it.' },
  reimbursements: { name: 'Reimbursements', hint: 'Expense claims.' },
  self_service: { name: 'Employee self-service', hint: 'Employees update their own profile and use the HR helpdesk.' },
  exit_management: { name: 'Exit management', hint: 'Terminations, resignations and completions.' },
  certificates: { name: 'Internship certificates', hint: 'Internship completion certificates.' },
  resignation_requests: { name: 'Employee resignation requests', hint: 'Employees can submit a resignation.' },
});

export async function loadFeatures() {
  const rows = await query('SELECT feature_key, enabled, category_ids, employee_overrides FROM feature_settings');
  const byKey = new Map(rows.map((r) => [r.feature_key, r]));
  return Object.fromEntries(
    Object.entries(FEATURES).map(([key, def]) => {
      const row = byKey.get(key);
      return [key, { enabled: row ? Boolean(row.enabled) : !def.off, category_ids: row?.category_ids ?? null, employee_overrides: row?.employee_overrides ?? {} }];
    }),
  );
}

/** Is a feature on for this employee? Pass no employee to ask only about the global switch. */
export function isFeatureOn(features, key, employee) {
  const f = features[key];
  if (!f?.enabled) return false;
  if (!employee) return true;
  const override = f.employee_overrides?.[employee.id];
  if (override !== undefined) return Boolean(override);
  return !f.category_ids?.length || f.category_ids.map(Number).includes(Number(employee.category_id));
}

export async function featureOn(key, employee) {
  return isFeatureOn(await loadFeatures(), key, employee);
}

export const featureOff = (key) => new AppError(403, 'FEATURE_DISABLED', `${FEATURES[key].name} is switched off`);

/** Route guard. HR is only subject to the global switch; everyone else must also be eligible. */
export function requireFeature(key) {
  return async (req, _res, next) => {
    const personal = hasPermission(req.user, 'hr:manage') || req.teamRoute ? undefined : req.employee;
    if (!(await featureOn(key, personal))) throw featureOff(key);
    next();
  };
}
