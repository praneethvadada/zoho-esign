/** Shared set-up for the HR tests: the app with a mail server, an HR account, and short helpers. */
import assert from 'node:assert/strict';
import { startMockSmtp } from './mockSmtp.js';
import { PASSWORD, setupIntegration, waitFor } from './setup.js';

export async function setupHr(dbName, env = {}) {
  const smtp = await startMockSmtp();
  const ctx = await setupIntegration({
    dbName,
    env: { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), MAIL_FROM_NAME: 'TRIVON PEOPLE', MAIL_FROM_EMAIL: 'hr@company.test', ZOHO_SIGN_EMBEDDED_SIGNING: 'true', ...env },
  });
  const dates = await import('../../utils/dates.js');
  const { hashPassword } = await import('../../services/crypto.service.js');
  const jobs = await import('../../modules/hr/jobs.js');
  const sync = await import('../../modules/zoho-sign/zohoSign.sync.js');
  const hash = await hashPassword(PASSWORD);

  /** Call the API and require a status (200 or 201 unless given). */
  async function call(who, method, path, json, status) {
    const r = await ctx.api(who, method, path.startsWith('/api') ? path : `/api/hr${path}`, { json });
    assert.ok(status ? r.status === status : r.status === 200 || r.status === 201, `${who} ${method} ${path}: ${r.status} ${Buffer.isBuffer(r.body) ? '' : JSON.stringify(r.body)}`);
    return Buffer.isBuffer(r.body) ? r.body : (r.body.data ?? r.body);
  }
  async function signIn(name, email) {
    await ctx.pool.query('UPDATE users SET password_hash = ? WHERE email = ?', [hash, email]);
    ctx.users[name] = { email };
    await ctx.login(name);
  }

  await call('admin', 'POST', '/api/users', { name: 'Hema HR', email: 'hr@test.local', role: 'hr', password: PASSWORD });
  await signIn('hr', 'hr@test.local');
  await call('admin', 'PUT', '/settings/company', {
    name: 'TRIVON SOFTWARE SOLUTIONS PRIVATE LIMITED', address: 'Hyderabad', website: '', employee_code_prefix: 'TSS',
    signatory_name: 'Sam Signatory', signatory_email: 'signatory@company.test', signatory_designation: 'Director', password_login: true,
  });
  const masters = await call('hr', 'GET', '/masters');
  const library = await call('hr', 'GET', '/documents/library');
  const by = (list, code) => Number(masters[list].find((x) => x.code === code).id);
  const type = (code) => Number(library.types.find((x) => x.code === code).id);

  /** Add someone and sign them in under `name`. */
  async function hire(name, extra = {}) {
    const email = `${name}@people.test`;
    const e = await call('hr', 'POST', '/employees', {
      full_name: `${name[0].toUpperCase()}${name.slice(1)} Test`, email, phone: '+91 9876543210', category_id: by('employment_categories', 'FULL_TIME'), department_id: by('departments', 'ENGINEERING'),
      designation_id: by('designations', 'SOFTWARE_ENGINEER'), joining_date: dates.addDays(dates.today(), -400), activate: true, ...extra,
    });
    if (extra.activate !== false) await signIn(name, email);
    return { ...e, email };
  }
  /** Mark every working day of a month present, except the ones given. */
  async function markMonth(employeeId, month, except = {}) {
    const view = await call('hr', 'GET', `/attendance/month?month=${month}&employee_id=${employeeId}`);
    for (const [date, d] of Object.entries(view.employees[0].days)) {
      if (d.status === 'unmarked') await call('hr', 'POST', '/attendance/mark', { date, entries: [{ employee_id: employeeId, status: except[date] ?? 'present' }] });
    }
    return Object.entries(view.employees[0].days).filter(([, d]) => d.status === 'unmarked').map(([date]) => date);
  }
  async function closeTimesheets(employeeId, month, outcome = 'excused') {
    const person = (await call('hr', 'GET', `/timesheets/team?month=${month}`)).find((p) => p.id === employeeId);
    for (const p of person?.periods ?? []) if (!p.final_outcome && !['approved', 'upcoming'].includes(p.status)) await call('hr', 'POST', '/timesheets/finalise', { employee_id: employeeId, period_start: p.period_start, outcome, reason: 'Test' });
  }
  /** Everyone signs at (mock) Zoho, then the app catches up. */
  async function completeSigning(generatedId) {
    const [[d]] = await ctx.pool.query('SELECT d.id, d.zoho_request_id FROM documents d JOIN generated_documents g ON g.document_id = d.id WHERE g.id = ?', [generatedId]);
    for (const a of ctx.zoho.state.requests.get(d.zoho_request_id).actions) a.action_status = 'SIGNED';
    ctx.zoho.state.setRequestStatus(d.zoho_request_id, 'completed');
    await sync.syncDocument(d.id, { source: 'test' });
    await waitFor(async () => (await call('hr', 'GET', `/documents/${generatedId}`)).has_signed);
  }
  const lastMonth = dates.monthOf(dates.addDays(dates.monthStart(dates.monthOf(dates.today())), -1));
  const teardown = async () => {
    await ctx.teardown();
    await smtp.close();
  };
  return { ctx, smtp, dates, jobs, sync, call, signIn, hire, by, type, masters, library, markMonth, closeTimesheets, completeSigning, lastMonth, teardown };
}
