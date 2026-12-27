/**
 * Background work for HR: dated status changes, reminders and email retries.
 * One process at a time (MySQL named lock), and every step can safely repeat.
 */
import { config } from '../../config/index.js';
import { query, withNamedLock } from '../../db/pool.js';
import { retryFailedEmails } from '../../services/email.service.js';
import { getSettings } from '../../services/settings.service.js';
import { addDays, daysBetween, formatLong, monthOf, today } from '../../utils/dates.js';
import { logger } from '../../utils/logger.js';
import { supervisorsOf } from './access.js';
import { approversFor } from './approvals.js';
import { calendars, employedOn } from './attendance.js';
import { reconcileSigning } from './documents.service.js';
import { missingProfileParts, policyFor } from './employees.service.js';
import { endDueAccess } from './exits.js';
import { applyDue } from './extensions.js';
import { isFeatureOn, loadFeatures } from './features.js';
import { hrUserIds, notify, once } from './notify.js';
import { timesheetStatus } from './timesheets.js';

/** Send once per key. The key says what the reminder is about, so a changed date is reminded about again. */
async function remind(key, message) {
  if (!message.userIds.some(Boolean)) return 0;
  if (!(await once(key))) return 0;
  await notify({ template: 'reminder', ...message });
  return 1;
}
/** Which repeat of an every-N-days reminder today is; null when it is switched off or on day zero. */
const repeat = (since, every) => (every && daysBetween(since, today()) >= every ? Math.floor(daysBetween(since, today()) / every) : null);
const dayOf = (value) => (value instanceof Date ? today(value) : value);

export async function sendReminders() {
  const s = await getSettings('reminders');
  const now = today();
  const features = await loadFeatures();
  const hr = await hrUserIds();
  let sent = 0;
  const due = async (column, days, extra, build) => {
    if (!days) return;
    for (const e of await query(`SELECT * FROM employees WHERE ${column} BETWEEN ? AND ? AND status <> 'exited' ${extra}`, [now, addDays(now, days)])) sent += await remind(`${column}:${e.id}:${e[column]}`, build(e));
  };
  await due('joining_date', s.joining_days, "AND status = 'pre_joining'", (e) => ({ userIds: [e.user_id, ...hr], title: `${e.full_name} joins on ${formatLong(e.joining_date)}`, message: 'Please check that everything is ready for the joining date.', link: '/' }));
  await due('probation_end_date', s.probation_days, 'AND probation_confirmed_on IS NULL', (e) => ({ userIds: hr, title: `Probation of ${e.full_name} ends on ${formatLong(e.probation_end_date)}`, message: 'Confirm it or decide the next step.', link: `/hr/employees/${e.id}` }));
  await due('end_date', s.end_date_days, "AND status <> 'on_notice'", (e) => ({ userIds: hr, title: `The engagement of ${e.full_name} ends on ${formatLong(e.end_date)}`, message: 'Extend it, or start the completion.', link: `/hr/employees/${e.id}` }));

  for (const e of await query("SELECT e.*, u.last_login_at FROM employees e JOIN users u ON u.id = e.user_id WHERE e.status <> 'exited' AND u.is_active = 1 AND e.profile_completed_at IS NULL")) {
    const n = repeat(dayOf(e.created_at), s.profile_every_days);
    if (n === null) continue;
    const missing = await missingProfileParts(e.id);
    if (!missing.length) continue;
    sent += e.last_login_at
      ? await remind(`profile:${e.id}:${n}`, { userIds: [e.user_id], title: 'Complete your profile', message: `Still needed: ${missing.join(', ')}.`, link: '/my/profile' })
      : await remind(`invitation:${e.id}:${n}`, { userIds: [e.user_id], title: 'Your account is waiting', message: 'Sign in with this email address to complete your profile.', link: '/login' });
  }
  for (const a of await query("SELECT * FROM approval_requests WHERE status = 'pending'")) {
    const n = repeat(dayOf(a.updated_at), s.approvals_every_days);
    if (n !== null) sent += await remind(`approval:${a.id}:${a.step_index}:${n}`, { userIds: await approversFor(a.steps[a.step_index], a.employee_id), title: 'A request is waiting for you', message: 'Open Approvals to decide it.', link: '/approvals' });
  }
  for (const x of await query("SELECT x.*, e.full_name, e.user_id FROM employee_exits x JOIN employees e ON e.id = x.employee_id WHERE x.status = 'in_progress'")) {
    const n = repeat(dayOf(x.created_at), s.exit_every_days);
    if (n === null) continue;
    const assets = await query('SELECT a.name FROM asset_assignments y JOIN assets a ON a.id = y.asset_id WHERE y.employee_id = ? AND y.returned_on IS NULL', [x.employee_id]);
    const open = await query('SELECT title FROM exit_clearances WHERE exit_id = ? AND cleared_at IS NULL', [x.id]);
    if (assets.length) sent += await remind(`asset:${x.id}:${n}`, { userIds: [x.user_id], title: 'Please return company assets', message: `Return before ${formatLong(x.last_working_date)}: ${assets.map((a) => a.name).join(', ')}.`, link: '/my/assets' });
    if (open.length) sent += await remind(`exit:${x.id}:${n}`, { userIds: hr, title: `Clearance is open for ${x.full_name}`, message: open.map((o) => o.title).join(', '), link: `/hr/exits/${x.id}` });
  }
  for (const x of await query("SELECT x.id, x.status, x.created_at, e.full_name FROM employment_extensions x JOIN employees e ON e.id = x.employee_id WHERE x.status = 'pending_document'")) {
    const n = repeat(dayOf(x.created_at), s.exit_every_days);
    if (n !== null) sent += await remind(`extension:${x.id}:${n}`, { userIds: hr, title: `The extension of ${x.full_name} is waiting for its document`, message: 'Finish or send the extension document.', link: '/hr/extensions' });
  }
  if (s.document_expiry_days) {
    for (const g of await query("SELECT g.id, g.title, g.expires_on FROM generated_documents g JOIN employees e ON e.id = g.employee_id WHERE g.status = 'final' AND g.expires_on BETWEEN ? AND ? AND e.status <> 'exited'", [now, addDays(now, s.document_expiry_days)])) sent += await remind(`document:${g.id}:${g.expires_on}`, { userIds: hr, title: `${g.title} expires on ${formatLong(g.expires_on)}`, message: 'Renew it if needed.', link: `/hr/documents/${g.id}` });
  }
  if (s.certificate_expiry_days && features.training.enabled) {
    for (const t of await query("SELECT a.id, a.certificate_expires_on, p.title, e.user_id FROM training_assignments a JOIN training_programs p ON p.id = a.program_id JOIN employees e ON e.id = a.employee_id WHERE a.certificate_expires_on BETWEEN ? AND ? AND e.status <> 'exited'", [now, addDays(now, s.certificate_expiry_days)])) sent += await remind(`certificate:${t.id}:${t.certificate_expires_on}`, { userIds: [t.user_id, ...hr], title: `The certificate for ${t.title} expires on ${formatLong(t.certificate_expires_on)}`, message: 'Plan the renewal.', link: '/my/training' });
  }

  const staff = await query("SELECT * FROM employees WHERE status IN ('active','on_notice')");
  if (s.timesheet) {
    for (const e of staff.filter((x) => isFeatureOn(features, 'timesheets', x))) {
      const { periods } = await timesheetStatus(e, monthOf(addDays(now, -1)));
      for (const p of periods.filter((x) => ['due', 'draft', 'missing'].includes(x.status) && !x.final_outcome && x.period_end < now && x.period_end >= addDays(now, -7))) {
        sent += await remind(`timesheet:${e.id}:${p.period_start}`, { userIds: [e.user_id], title: 'Timesheet not submitted', message: `Please submit your timesheet for ${formatLong(p.period_start)}.`, link: '/my/timesheets', template: 'timesheet_reminder' });
      }
    }
  }
  if (s.attendance && features.manager_attendance.enabled) {
    // Yesterday's working day, so managers have had the whole day to mark it.
    const day = addDays(now, -1);
    const dayType = await calendars(staff, day, day);
    const marked = new Set((await query('SELECT employee_id FROM attendance_records WHERE work_date = ? AND status IS NOT NULL', [day])).map((r) => Number(r.employee_id)));
    const perManager = new Map();
    for (const e of staff.filter((x) => employedOn(x, day) && dayType(x.id, day) === 'working' && !marked.has(Number(x.id)))) {
      if (!(await policyFor(e)).attendance_required) continue;
      for (const m of await supervisorsOf(e.id)) if (m.kind === 'manager' && m.user_id) perManager.set(m.user_id, [...(perManager.get(m.user_id) ?? []), e.full_name]);
    }
    for (const [userId, names] of perManager) sent += await remind(`attendance:${userId}:${day}`, { userIds: [userId], title: `Attendance for ${formatLong(day)} is not marked`, message: `${names.length} person(s): ${names.slice(0, 10).join(', ')}.`, link: '/team/attendance', template: 'attendance_notification' });
  }
  return sent;
}

/** Statuses that change because a date has come. */
export async function applyDates() {
  const joined = await query("UPDATE employees SET status = 'active' WHERE status = 'pre_joining' AND joining_date <= ?", [today()]);
  return { joined: joined.affectedRows, extensions: await applyDue(), access_ended: await endDueAccess() };
}

export async function runHrJobs() {
  return withNamedLock('hr_jobs', async () => {
    const summary = {};
    for (const [name, job] of Object.entries({ dates: applyDates, signing: reconcileSigning, reminders: sendReminders, emails: retryFailedEmails })) {
      try {
        summary[name] = await job();
      } catch (err) {
        logger.error({ err, job: name }, 'An HR job failed');
        summary[name] = 'failed';
      }
    }
    await query('DELETE FROM otp_verifications WHERE created_at < UTC_TIMESTAMP() - INTERVAL 2 DAY');
    await query('DELETE FROM user_sessions WHERE expires_at < UTC_TIMESTAMP() - INTERVAL 7 DAY');
    return summary;
  });
}

let timer;
export function startHrJobs() {
  if (timer) return;
  const tick = () => runHrJobs().catch((err) => logger.error({ err }, 'HR jobs failed'));
  timer = setInterval(tick, config.hrJobsIntervalSeconds * 1000);
  timer.unref();
  setTimeout(tick, 10_000).unref();
}
export function stopHrJobs() {
  clearInterval(timer);
  timer = null;
}
