/** Pay arithmetic and document composition: no database needed. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { compose } from '../modules/hr/compose.js';
import { calculatePay } from '../modules/hr/payroll.calc.js';
import { renderDocument } from '../modules/hr/pdf.js';
import { dateRange, weekday } from '../utils/dates.js';

const month = '2026-04'; // 30 days, 22 working days
const dayType = (d) => (weekday(d) > 5 ? 'weekly_off' : 'working');
const working = dateRange('2026-04-01', '2026-04-30').filter((d) => dayType(d) === 'working');
const comp = (x = {}) => ({ is_applicable: true, comp_type: 'salary', amount: 30000, frequency: 'monthly', effective_from: '2026-01-01', effective_to: null, attendance_based: true, timesheet_based: false, unpaid_leave_deduction: true, overtime_rate: null, allowances: [], deductions: [], status: 'active', ...x });
const pay = (o = {}) => calculatePay({
  month, employee: { joining_date: '2026-01-01' }, compensation: [comp()], dayType, attendance: Object.fromEntries(working.map((d) => [d, { status: 'present' }])),
  policy: { payroll_divisor: 'calendar_days', payroll_fixed_days: 30, timesheet_hours: 8, attendance_required: true }, ...o,
});
const present = (changes) => ({ ...Object.fromEntries(working.map((d) => [d, { status: 'present' }])), ...changes });

describe('payroll', () => {
  test('a full month pays the full amount, with nothing to resolve', () => assert.deepEqual([pay().net, pay().exceptions], [30000, []]));
  test('the divisor is configurable', () => {
    const attendance = present({ [working[0]]: { status: 'absent' } });
    const policy = { payroll_fixed_days: 25, timesheet_hours: 8, attendance_required: true };
    assert.equal(pay({ attendance }).net, 29000);
    assert.equal(pay({ attendance, policy: { ...policy, payroll_divisor: 'working_days' } }).net, 28636.36);
    assert.equal(pay({ attendance, policy: { ...policy, payroll_divisor: 'fixed' } }).net, 28800);
  });
  test('joining and leaving mid-month is prorated', () => {
    assert.equal(pay({ employee: { joining_date: '2026-04-16' } }).net, 15000);
    assert.equal(pay({ employee: { joining_date: '2026-01-01', exit_date: '2026-04-10' } }).net, 10000);
  });
  test('a revision mid-month pays each part at its own rate', () => assert.equal(pay({ compensation: [comp({ amount: 60000, effective_from: '2026-04-16' }), comp({ effective_to: '2026-04-15' })] }).net, 45000));
  test('paid leave costs nothing; unpaid leave and half days do', () => {
    assert.equal(pay({ attendance: present({ [working[0]]: { status: 'leave', paidLeave: true } }) }).net, 30000);
    assert.equal(pay({ attendance: present({ [working[0]]: { status: 'leave', paidLeave: false } }) }).net, 29000);
    assert.equal(pay({ attendance: present({ [working[0]]: { status: 'half_day' } }) }).net, 29500);
  });
  test('unmarked days are never treated as absence, but must be resolved', () => {
    const p = pay({ attendance: {} });
    assert.equal(p.net, 30000);
    assert.equal(p.exceptions[0].blocking, true);
  });
  test('allowances, capped percentages, adjustments, claims and overtime', () => {
    const p = pay({
      compensation: [comp({ overtime_rate: 100, allowances: [{ label: 'Internet', kind: 'fixed', value: 500, prorate: false }], deductions: [{ label: 'PF', kind: 'percent', value: 12, cap: 1800 }] })],
      adjustments: [{ label: 'Bonus', amount: 1000, reason: 'x' }, { label: 'Advance', amount: -200, reason: 'x' }], claims: [{ id: 1, category: 'Travel', amount: 300 }],
      timesheets: [{ period_start: working[0], period_end: working[0], status: 'approved', hours: { [working[0]]: 10 } }],
    });
    assert.deepEqual([p.gross, p.deductions, p.reimbursements, p.net], [31700, 2000, 300, 30000]);
  });
  test('hold, suspension and hourly pay', () => {
    assert.equal(pay({ compensation: [comp({ status: 'hold' })] }).held, true);
    assert.equal(pay({ compensation: [comp({ status: 'suspended' })] }).net, 0);
    assert.equal(pay({ compensation: [comp({ frequency: 'hourly', amount: 500 })], timesheets: [{ period_start: working[0], period_end: working[1], status: 'approved', hours: { [working[0]]: 8, [working[1]]: 6 } }] }).net, 7000);
  });
});

describe('documents', () => {
  const clause = (id, code, condition_key, is_mandatory = true) => ({ id, code, title: code, body: `${code} text {{employee_name}}`, version: 1, is_mandatory, condition_key });
  test('conditions pick clauses and text; optional clauses can be left out', () => {
    const template = { body: '{{#if stipend}}Paid{{/if}}{{#if !stipend}}Not paid{{/if}}\n{{clauses}}', required_fields: [] };
    const clauses = [clause(1, 'PAY', 'stipend'), clause(2, 'NOPAY', 'unpaid'), clause(3, 'EXTRA', 'always', false)];
    const r = compose(template, clauses, { values: { employee_name: 'Asha' }, flags: { stipend: true }, optionalClauseIds: [] });
    assert.deepEqual(r.clauses.map((c) => c.code), ['PAY']);
    assert.match(r.body, /^Paid\n## 1\. PAY\nPAY text Asha$/);
  });
  test('missing values are reported and stay visible; values cannot inject markup', () => {
    const r = compose({ body: '{{employee_name}} {{end_date}}' }, [], { values: { employee_name: '{{salary_amount}} [[signature:company]] **x**' }, flags: {} });
    assert.deepEqual(r.missing, ['end_date']);
    assert.equal(r.body, 'salary_amount signature:company x {{end_date}}');
  });
  test('signature positions match the page they are on, even across pages', async () => {
    const body = `${'A long paragraph of text. '.repeat(400)}\n\n[[signature:company]] [[signature:employee]]`;
    const r = await renderDocument({ company: { name: 'TRIVON' }, title: 'T', body, signers: { employee: { name: 'Asha' }, company: { name: 'Sam' } } });
    assert.ok(r.pages.length > 1);
    assert.deepEqual(r.anchors.map((a) => [a.role, a.page]), [['company', r.pages.length - 1], ['employee', r.pages.length - 1]]);
    for (const a of r.anchors) assert.ok(a.x >= 0 && a.x + a.width <= 596 && a.y >= 0 && a.y + a.height <= 842);
  });
});
