import { query } from '../db/pool.js';

/** Settings HR and administrators change in the app. Secrets stay in environment variables. */
export const DEFAULT_SETTINGS = Object.freeze({
  company: {
    name: 'TRIVON SOFTWARE SOLUTIONS PRIVATE LIMITED',
    address: '',
    website: '',
    employee_code_prefix: 'TSS',
    signatory_name: '',
    signatory_email: '',
    signatory_designation: '',
    password_login: true,
  },
  approvals: { leave: ['manager'], expense: ['manager', 'hr'], extension: [], payroll: [] },
  reminders: {
    joining_days: 3, probation_days: 14, end_date_days: 30, document_expiry_days: 30, certificate_expiry_days: 30,
    profile_every_days: 7, exit_every_days: 3, timesheet: true, attendance: true, approvals_every_days: 2,
  },
});

export async function getSettings(key) {
  const rows = await query('SELECT value FROM system_settings WHERE setting_key = ?', [key]);
  return { ...DEFAULT_SETTINGS[key], ...(rows[0]?.value ?? {}) };
}

export async function saveSettings(key, value, userId, db) {
  await query(
    `INSERT INTO system_settings (setting_key, value, updated_by) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE value = VALUES(value), updated_by = VALUES(updated_by)`,
    [key, JSON.stringify(value), userId],
    db,
  );
}
