/**
 * Payroll arithmetic, with no database access so every rule can be tested.
 *
 * Pay for each compensation period in the month =
 *   amount × (share of the month employed on those terms) − unpaid days × (amount ÷ divisor)
 * The divisor comes from the person's policy (calendar days, working days or
 * a fixed number); it is never assumed.
 */
import { dateRange, maxDate, minDate, monthEnd, monthStart } from '../../utils/dates.js';

export const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * @param {object} i
 * @param {string} i.month
 * @param {{joining_date:string, exit_date?:string}} i.employee
 * @param {object[]} i.compensation records, newest first
 * @param {(day:string)=>'working'|'weekly_off'|'holiday'} i.dayType
 * @param {Record<string,{status:string, paidLeave?:boolean}>} i.attendance by date
 * @param {{period_start:string, period_end:string, status:string, final_outcome?:string, hours:Record<string,number>}[]} i.timesheets
 * @param {{payroll_divisor:string, payroll_fixed_days:number, timesheet_hours:number, attendance_required:boolean}} i.policy
 */
export function calculatePay({ month, employee, compensation, dayType, attendance = {}, timesheets = [], policy, adjustments = [], claims = [] }) {
  const [first, last] = [monthStart(month), monthEnd(month)];
  const monthDays = dateRange(first, last);
  const workingInMonth = monthDays.filter((d) => dayType(d) === 'working').length;
  const [from, to] = [maxDate(first, employee.joining_date), minDate(last, employee.exit_date ?? last)];
  const employedDays = from <= to ? dateRange(from, to) : [];
  const lines = [];
  const exceptions = [];
  const days = { calendar: monthDays.length, working: workingInMonth, employed: employedDays.length, unpaid: 0, paid_leave: 0, absent: 0, unmarked: 0 };
  let held = false;
  let basic = 0;

  // One segment per compensation record in force during the month.
  const segments = new Map();
  for (const d of employedDays) {
    const c = compensation.find((r) => r.effective_from <= d && (!r.effective_to || r.effective_to >= d));
    if (c) segments.set(c, [...(segments.get(c) ?? []), d]);
  }
  const unpaidByTimesheet = new Set(timesheets.filter((t) => t.final_outcome === 'unpaid').flatMap((t) => dateRange(t.period_start, t.period_end)));
  const acceptedHours = {};
  for (const t of timesheets) if (t.status === 'approved' || t.final_outcome === 'accepted') for (const [d, h] of Object.entries(t.hours ?? {})) acceptedHours[d] = (acceptedHours[d] ?? 0) + h;

  for (const [c, dates] of segments) {
    if (!c.is_applicable) continue;
    if (c.status === 'suspended') {
      lines.push({ label: 'Compensation suspended', kind: 'info', amount: 0 });
      continue;
    }
    if (c.status === 'hold') held = true;
    const working = dates.filter((d) => dayType(d) === 'working');
    let unpaid = 0;
    for (const d of working) {
      const a = attendance[d];
      let lost = 0;
      if (!a?.status) {
        if (c.attendance_based && policy.attendance_required) days.unmarked++;
      } else if (a.status === 'absent') {
        days.absent++;
        if (c.attendance_based) lost = 1;
      } else if (a.status === 'half_day') {
        if (a.paidLeave) days.paid_leave += 0.5;
        else if (a.paidLeave === false ? c.unpaid_leave_deduction : c.attendance_based) lost = 0.5;
      } else if (a.status === 'leave') {
        // Leave with no approved request behind it counts as unpaid.
        if (a.paidLeave) days.paid_leave++;
        else if (c.unpaid_leave_deduction) lost = 1;
      }
      if (c.timesheet_based && unpaidByTimesheet.has(d)) lost = 1; // never more than one day for one day
      unpaid += lost;
    }
    days.unpaid += unpaid;

    const name = c.comp_type === 'stipend' ? 'Stipend' : 'Salary';
    const hours = dates.reduce((n, d) => n + (acceptedHours[d] ?? 0), 0);
    let share; // part of the month on these terms, used to prorate fixed allowances
    let pay;
    let perDay = 0;
    if (c.frequency === 'monthly') {
      const byWorking = policy.payroll_divisor === 'working_days';
      const divisor = { calendar_days: monthDays.length, working_days: workingInMonth || 1, fixed: policy.payroll_fixed_days }[policy.payroll_divisor];
      share = byWorking ? working.length / (workingInMonth || 1) : dates.length / monthDays.length;
      perDay = c.amount / divisor;
      pay = c.amount * share;
    } else {
      share = dates.length / monthDays.length;
      if (c.frequency === 'weekly') {
        const perWeek = monthDays.filter((d) => dayType(d) !== 'weekly_off').length / (monthDays.length / 7) || 1;
        perDay = c.amount / Math.round(perWeek);
        pay = perDay * dates.filter((d) => dayType(d) !== 'weekly_off').length;
      } else if (c.frequency === 'daily') {
        perDay = c.amount;
        pay = perDay * working.length;
      } else if (c.frequency === 'hourly') pay = c.amount * hours;
      else pay = c.effective_from >= first && c.effective_from <= last ? c.amount : 0;
    }
    const deduction = Math.min(perDay * unpaid, pay);
    const earned = round2(pay - deduction);
    basic += earned;
    lines.push({ label: name, kind: 'earning', amount: round2(pay), note: c.frequency === 'hourly' ? `${hours} approved hours` : `${dates[0]} to ${dates.at(-1)}` });
    if (deduction) lines.push({ label: `Unpaid days (${unpaid})`, kind: 'earning', amount: -round2(deduction) });

    if (c.overtime_rate) {
      const extra = dates.reduce((n, d) => n + Math.max(0, (acceptedHours[d] ?? 0) - (dayType(d) === 'working' ? policy.timesheet_hours : 0)), 0);
      if (extra) lines.push({ label: `Overtime (${extra} hours)`, kind: 'earning', amount: round2(extra * c.overtime_rate) });
    }
    const item = (x) => {
      const raw = x.kind === 'percent' ? (earned * x.value) / 100 : x.value * (x.prorate ? share : 1);
      return round2(x.cap ? Math.min(raw, x.cap) : raw);
    };
    for (const x of c.allowances ?? []) lines.push({ label: x.label, kind: 'earning', amount: item(x) });
    for (const x of c.deductions ?? []) lines.push({ label: x.label, kind: 'deduction', amount: item(x) });
  }

  for (const a of adjustments) lines.push({ label: a.label, kind: a.amount < 0 ? 'deduction' : 'earning', amount: round2(Math.abs(Number(a.amount))), note: a.reason, adjustment: true });
  for (const c of claims) lines.push({ label: `Reimbursement: ${c.category}`, kind: 'reimbursement', amount: round2(Number(c.amount)), claim_id: Number(c.id) });

  const sum = (...kinds) => round2(lines.filter((l) => kinds.includes(l.kind)).reduce((n, l) => n + l.amount, 0));
  const gross = sum('earning');
  const deductions = sum('deduction');
  const net = round2(gross - deductions + sum('reimbursement'));
  if (days.unmarked) exceptions.push({ message: `${days.unmarked} working day(s) have no attendance`, blocking: true });
  if (net < 0) exceptions.push({ message: 'Deductions are more than the pay', blocking: true });
  const paidDates = [...segments].reduce((n, [, d]) => n + d.length, 0);
  if (employedDays.length > paidDates) exceptions.push({ message: `No compensation is recorded for ${employedDays.length - paidDates} day(s)`, blocking: true });
  if (held) exceptions.push({ message: 'Compensation is on hold', blocking: false });
  return { days, lines, gross, deductions, reimbursements: sum('reimbursement'), basic: round2(basic), net, held, exceptions };
}
