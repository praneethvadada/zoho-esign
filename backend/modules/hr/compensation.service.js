import { z } from 'zod';
import { query } from '../../db/pool.js';
import { audit } from '../../services/audit.service.js';
import { addDays } from '../../utils/dates.js';
import { conflict, unprocessable } from '../../utils/errors.js';
import { insert, updateRow } from '../../utils/sql.js';
import { featureOff, featureOn } from './features.js';
import { money, optDate, optMoney, optText, text } from './schemas.js';

const items = z.array(z.object({
  label: text(100), kind: z.enum(['fixed', 'percent']).default('fixed'), value: money,
  /** Most a percentage can come to, e.g. a statutory ceiling. */
  cap: optMoney,
  prorate: z.boolean().default(true),
})).max(20).default([]);

export const compensationSchema = z.object({
  is_applicable: z.boolean(), comp_type: z.enum(['salary', 'stipend']), amount: money.default(0),
  frequency: z.enum(['monthly', 'weekly', 'daily', 'hourly', 'one_time']).default('monthly'),
  effective_from: optDate, effective_to: optDate, attendance_based: z.boolean().default(true), timesheet_based: z.boolean().default(false),
  unpaid_leave_deduction: z.boolean().default(true), overtime_rate: optMoney, allowances: items, deductions: items,
  payment_method: optText(60), status: z.enum(['active', 'hold', 'suspended']).default('active'), reason: optText(1000),
}).refine((v) => !v.is_applicable || v.amount > 0, { path: ['amount'], message: 'Enter an amount, or choose "not paid"' });

const read = (r) => ({ ...r, id: Number(r.id), amount: Number(r.amount), overtime_rate: r.overtime_rate === null ? null : Number(r.overtime_rate), is_applicable: Boolean(r.is_applicable), attendance_based: Boolean(r.attendance_based), timesheet_based: Boolean(r.timesheet_based), unpaid_leave_deduction: Boolean(r.unpaid_leave_deduction) });

export async function listCompensation(employeeId, db) {
  return (await query('SELECT * FROM compensation_records WHERE employee_id = ? ORDER BY effective_from DESC, id DESC', [employeeId], db)).map(read);
}

export const compensationOn = (records, date) => records.find((r) => r.effective_from <= date && (!r.effective_to || r.effective_to >= date)) ?? null;

/** A revision starts a new record and closes the earlier one; past terms are never edited. */
export async function addCompensation(employeeId, data, req, conn) {
  if (!data.effective_from) throw unprocessable('Choose a start date', [{ path: 'effective_from', message: 'Required' }]);
  if (data.effective_to && data.effective_to < data.effective_from) throw unprocessable('Check the dates', [{ path: 'effective_to', message: 'Before the start date' }]);
  if (data.is_applicable && data.comp_type === 'stipend' && !(await featureOn('stipend'))) throw featureOff('stipend');
  const paid = await query("SELECT r.month FROM payroll_runs r JOIN payroll_entries p ON p.run_id = r.id WHERE p.employee_id = ? AND r.status = 'finalised' AND r.month >= ? LIMIT 1", [employeeId, data.effective_from.slice(0, 7)], conn);
  if (paid.length) throw conflict(`Payroll for ${paid[0].month} is final. Start the change in a later month and use a payroll adjustment for the difference.`);
  const records = await listCompensation(employeeId, conn);
  const before = compensationOn(records, data.effective_from);
  for (const r of records) {
    // A revision from the same day replaces one entered by mistake; the old record stays in the history.
    if (r.effective_from > data.effective_from) throw conflict(`There is already a revision from ${r.effective_from}. Choose a later start date.`);
    if (!r.effective_to || r.effective_to >= data.effective_from) await updateRow('compensation_records', r.id, { effective_to: addDays(data.effective_from, -1) }, conn);
  }
  const row = { ...data, amount: data.is_applicable ? data.amount : 0, employee_id: employeeId, created_by: req.user?.id };
  const id = await insert('compensation_records', row, conn);
  const summary = (r) => r && { type: r.comp_type, applicable: r.is_applicable, amount: r.is_applicable ? r.amount : 0, frequency: r.frequency, status: r.status };
  await audit(req, { action: 'compensation.changed', entity: 'compensation', id, employeeId, before: summary(before), after: { ...summary(row), from: data.effective_from }, reason: data.reason }, conn);
  return id;
}
