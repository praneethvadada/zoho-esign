/** The ten acceptance scenarios for TRIVON PEOPLE, each run through the real API. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { setupHr } from './helpers/hr.js';
import { SIGNED_PDF } from './helpers/mockZoho.js';
import { databaseAvailable, waitFor } from './helpers/setup.js';

const hasDb = await databaseAvailable();

describe('acceptance scenarios', { skip: hasDb ? false : 'MySQL not reachable' }, () => {
  let h; let call; let d; let now; let manager; let paid; let unpaid;
  before(async () => {
    h = await setupHr('zoho_esign_test_acceptance');
    ({ call, dates: d } = h);
    now = d.today();
    manager = await h.hire('manager');
  });
  after(async () => h?.teardown());
  const intern = (extra) => ({ category_id: h.by('employment_categories', 'INTERN'), designation_id: h.by('designations', 'INTERN'), end_date: d.addDays(now, 60), manager_ids: [manager.id], ...extra });
  const issue = async (code, employeeId, values) => {
    const { id } = await call('hr', 'POST', '/documents', { employee_id: employeeId, type_id: h.type(code), values });
    await call('hr', 'POST', `/documents/${id}/approve`);
    return id;
  };

  test('1. paid intern: ₹8,000 stipend, agreement signed in the app, attendance, payroll and payslip', async () => {
    paid = await h.hire('paid', intern({ joining_date: d.monthStart(h.lastMonth), compensation: { is_applicable: true, comp_type: 'stipend', amount: 8000, frequency: 'monthly' } }));
    assert.match(paid.employee_code, /^TSS-\d{4}$/);
    assert.ok(h.smtp.to('paid@people.test').some((m) => /Welcome to/.test(m.subject)));
    const { id } = await call('hr', 'POST', '/documents', { employee_id: paid.id, type_id: h.type('INTERNSHIP_AGREEMENT') });
    const draft = await call('hr', 'GET', `/documents/${id}`);
    assert.match(draft.body, /stipend of \*\*₹8,000 per month\*\*/);
    assert.doesNotMatch(draft.body, /No Remuneration|Your salary|\{\{/);
    assert.equal((await call('hr', 'GET', `/documents/${id}/pdf`)).subarray(0, 5).toString(), '%PDF-');
    await call('hr', 'POST', `/documents/${id}/send`, {}, 409); // not approved yet
    await call('hr', 'POST', `/documents/${id}/approve`);
    await call('hr', 'POST', `/documents/${id}/send`, {});
    assert.equal((await call('hr', 'GET', `/documents/${id}`)).status, 'signing');
    const [[{ fields }]] = await h.ctx.pool.query('SELECT COUNT(*) AS fields FROM document_signature_fields f JOIN generated_documents g ON g.document_id = f.document_id WHERE g.id = ?', [id]);
    assert.equal(fields, 2, 'one signature field for each party');
    assert.equal((await call('paid', 'GET', '/api/me/signing')).length, 1);
    await h.completeSigning(id);
    const mine = await call('paid', 'GET', '/documents/mine');
    assert.deepEqual([mine[0].id, mine[0].e_signed], [id, true]);
    assert.deepEqual(await call('paid', 'GET', `/documents/mine/${id}/pdf`), SIGNED_PDF);
    await call('hr', 'PUT', `/documents/${id}`, { body: 'changed' }, 409); // signed documents are never overwritten

    const days = await h.markMonth(paid.id, h.lastMonth);
    await h.closeTimesheets(paid.id, h.lastMonth);
    // One absence costs one calendar day of the stipend.
    await call('hr', 'POST', '/attendance/mark', { date: days[0], reason: 'Correction', entries: [{ employee_id: paid.id, status: 'absent' }] });
    await call('hr', 'POST', `/payroll/${h.lastMonth}/calculate`);
    const entry = (await call('hr', 'GET', `/payroll/${h.lastMonth}`)).entries.find((e) => Number(e.employee_id) === paid.id);
    const calendar = Number(d.monthEnd(h.lastMonth).slice(8));
    assert.equal(entry.net, Math.round((8000 - 8000 / calendar) * 100) / 100);
    assert.deepEqual(entry.exceptions, []);
  });

  test('2. unpaid intern: no pay clause, and nothing to pay', async () => {
    unpaid = await h.hire('unpaid', intern({ joining_date: d.monthStart(h.lastMonth), compensation: { is_applicable: false, comp_type: 'stipend' } }));
    const { id } = await call('hr', 'POST', '/documents', { employee_id: unpaid.id, type_id: h.type('INTERNSHIP_AGREEMENT') });
    const { body } = await call('hr', 'GET', `/documents/${id}`);
    assert.match(body, /No Remuneration/);
    assert.doesNotMatch(body, /stipend of|₹/);
    await h.markMonth(unpaid.id, h.lastMonth);
    await h.closeTimesheets(unpaid.id, h.lastMonth);
    await call('hr', 'POST', `/payroll/${h.lastMonth}/calculate`);
    const entry = (await call('hr', 'GET', `/payroll/${h.lastMonth}`)).entries.find((e) => Number(e.employee_id) === unpaid.id);
    assert.equal(entry.net, 0);
  });

  test('3. employee without Zoho: onboarded with a signed paper copy', async () => {
    const e = await h.hire('paper', { onboarding_mode: 'manual', compensation: { is_applicable: true, comp_type: 'salary', amount: 50000 } });
    const id = await issue('EMPLOYMENT_AGREEMENT', e.id);
    await call('hr', 'POST', `/documents/${id}/finalise`, {}, 409); // a signature is still needed
    const form = new FormData();
    form.append('purpose', 'signed_copy');
    form.append('file', new Blob([SIGNED_PDF], { type: 'application/pdf' }), 'scan.pdf');
    const file = (await h.ctx.api('hr', 'POST', '/api/hr/files', { form })).body.data;
    await call('hr', 'POST', `/documents/${id}/finalise`, { manual_file_id: file.id });
    assert.deepEqual(await call('paper', 'GET', `/documents/mine/${id}/pdf`), SIGNED_PDF);
    const calls = h.ctx.zoho.state.calls.filter((c) => c.path === '/api/v1/requests').length;
    assert.equal(calls, 1, 'only scenario 1 used Zoho');
    for (const t of (await call('hr', 'GET', `/employees/${e.id}`)).onboarding_tasks) await call('hr', 'PUT', `/employees/${e.id}/tasks/${t.id}`, { done: true });
    await call('hr', 'POST', `/employees/${e.id}/complete-onboarding`);
  });

  test('4. attendance login off: check-in is blocked, the manager marks, the employee still sees it', async () => {
    await call('paid', 'POST', '/attendance/me/check-in', undefined, 403);
    const mark = { date: now, entries: [{ employee_id: paid.id, status: 'present' }, { employee_id: unpaid.id, status: 'wfh' }] };
    await call('manager', 'POST', '/attendance/mark', mark);
    const { attendance } = await call('manager', 'GET', '/dashboard/team');
    assert.deepEqual([attendance.total, attendance.present, attendance.absent], [2, 2, 0]);
    assert.equal((await call('paid', 'GET', `/attendance/me?month=${d.monthOf(now)}`)).days.length > 27, true);
    assert.equal((await call('paid', 'GET', `/attendance/me?month=${d.monthOf(now)}`)).today.status, 'present');
    await call('hr', 'PUT', '/features/attendance_login', { enabled: true });
    assert.ok((await call('paid', 'POST', '/attendance/me/check-in')).check_in);
  });

  test('5. missed timesheet: flagged and reminded once, never an absence', async () => {
    const e = await h.hire('late', { joining_date: d.addDays(now, -5), manager_ids: [manager.id], work_days: [1, 2, 3, 4, 5, 6, 7] });
    const day = d.addDays(now, -3);
    await call('manager', 'POST', '/attendance/mark', { date: day, entries: [{ employee_id: e.id, status: 'present' }] });
    const month = d.monthOf(day);
    const { periods } = await call('late', 'GET', `/timesheets/me?month=${month}`);
    assert.equal(periods.find((p) => p.period_start === day).status, 'missing');
    await h.jobs.runHrJobs();
    await h.jobs.runHrJobs();
    const yesterdayMonth = d.monthOf(d.addDays(now, -1));
    if (yesterdayMonth === month) {
      const mails = h.smtp.to('late@people.test').filter((m) => /Timesheet not submitted/.test(m.subject));
      const expected = periods.filter((p) => p.period_end < now && ['missing', 'due'].includes(p.status)).length;
      assert.equal(mails.length, expected, 'one reminder per timesheet, however often the job runs');
    }
    assert.equal((await call('late', 'GET', `/attendance/me?month=${month}`)).employees[0].days[day].status, 'present');
  });

  test('6. extension: applied only after its agreement is signed and its date has come', async () => {
    const before = await call('hr', 'GET', `/employees/${paid.id}`);
    const newEnd = d.addDays(before.end_date, 90);
    const x = await call('hr', 'POST', '/extensions', {
      employee_id: paid.id, new_end_date: newEnd, effective_date: now, reason: 'Good work', document_type_id: h.type('INTERNSHIP_EXTENSION_AGREEMENT'),
      compensation: { is_applicable: true, comp_type: 'stipend', amount: 10000 },
    });
    assert.equal(x.status, 'pending_document');
    const g = await call('hr', 'GET', `/documents/${x.generated_document_id}`);
    assert.match(g.body, /₹10,000 per month/);
    assert.ok(g.body.includes(d.formatLong(newEnd)));
    await call('hr', 'POST', `/documents/${g.id}/approve`);
    await call('hr', 'POST', `/documents/${g.id}/send`, {});
    assert.equal((await call('hr', 'GET', `/employees/${paid.id}`)).end_date, before.end_date, 'nothing changes before signing');
    await h.completeSigning(g.id);
    const e = await waitFor(async () => {
      const row = await call('hr', 'GET', `/employees/${paid.id}`);
      return row.end_date === newEnd && row;
    });
    assert.equal(e.original_end_date, before.end_date);
    assert.equal(e.current_compensation.amount, 10000);
    assert.equal(e.compensation.length, 2, 'the earlier stipend stays in the history');
    assert.ok(e.employment_history.some((r) => r.kind === 'extension'));
  });

  const clearAll = async (exitId) => {
    const exit = await call('hr', 'GET', `/exits/${exitId}`);
    for (const c of exit.clearances) await call('hr', 'PUT', `/exits/${exitId}/clearances/${c.item_key}`, { cleared: true, note: 'Checked' });
  };

  test('7. early termination: any time, with a reason, clearance, settlement and access ended', async () => {
    const e = await h.hire('leaver', intern({ joining_date: d.addDays(now, -20), compensation: { is_applicable: true, comp_type: 'stipend', amount: 9000 } }));
    await call('hr', 'POST', '/exits', { employee_id: e.id, kind: 'termination', reason: 'Bad reason', notice_date: now, last_working_date: now }, 422);
    const { id } = await call('hr', 'POST', '/exits', { employee_id: e.id, kind: 'termination', reason: 'Repeated absenteeism', notice_date: now, last_working_date: now, remarks: 'Internal note' });
    await call('hr', 'POST', `/exits/${id}/complete`, undefined, 409); // clearance is open
    await call('hr', 'PUT', `/exits/${id}/clearances/settlement`, { cleared: true }, 409); // not calculated
    assert.ok((await call('hr', 'POST', `/exits/${id}/settlement`)).lines.length);
    await clearAll(id);
    await call('hr', 'POST', `/exits/${id}/complete`);
    assert.equal((await call('hr', 'GET', `/employees/${e.id}`)).status, 'exited', 'the record is kept');
    await call('leaver', 'GET', '/dashboard/me', undefined, 401);
    assert.ok(!h.smtp.to('leaver@people.test').some((m) => /certificate|relieving/i.test(m.subject)));
  });

  test('8. completion without a certificate: none is created and nothing is emailed', async () => {
    const sentBefore = h.smtp.to('unpaid@people.test').length;
    const { id } = await call('hr', 'POST', '/exits', { employee_id: unpaid.id, kind: 'completion', reason: 'Internship completed', notice_date: now, last_working_date: now, documents: [] });
    await call('hr', 'POST', `/exits/${id}/settlement`);
    await clearAll(id);
    await call('hr', 'POST', `/exits/${id}/complete`);
    const docs = (await h.ctx.api('hr', 'GET', `/api/hr/documents?employee_id=${unpaid.id}&stage=exit`)).body;
    assert.equal(docs.total, 0);
    assert.equal(h.smtp.to('unpaid@people.test').length, sentBefore);
  });

  test('9. completion with a certificate: issued without Zoho and emailed when HR asks', async () => {
    const e = await h.hire('graduate', intern({ joining_date: d.addDays(now, -30) }));
    const { id } = await call('hr', 'POST', '/exits', { employee_id: e.id, kind: 'completion', reason: 'Internship completed', notice_date: now, last_working_date: now, documents: ['INTERNSHIP_CERTIFICATE'] });
    assert.match((await call('hr', 'GET', `/exits/${id}`)).clearances.find((c) => c.item_key === 'documents').blocked, /internship certificate/);
    const zohoBefore = h.ctx.zoho.state.requests.size;
    const doc = await issue('INTERNSHIP_CERTIFICATE', e.id);
    assert.equal((await call('hr', 'POST', `/documents/${doc}/finalise`, { email: true })).emailed, true);
    assert.equal(h.ctx.zoho.state.requests.size, zohoBefore);
    const mail = h.smtp.to('graduate@people.test').at(-1);
    assert.match(mail.text, /application\/pdf/);
    assert.equal(mail.from, 'hr@company.test');
    assert.equal((await call('hr', 'GET', `/exits/${id}`)).clearances.find((c) => c.item_key === 'documents').blocked, null);
  });

  test('10. features and roles: switching a feature off hides it, blocks it and keeps its records', async () => {
    const me = async (who) => call(who, 'GET', '/api/auth/me');
    assert.ok((await me('paid')).features.includes('leave'));
    assert.equal((await me('manager')).is_supervisor, true);
    const type = h.by('leave_types', 'CASUAL');
    const day = d.dateRange(d.addDays(now, 1), d.addDays(now, 14)).find((x) => d.weekday(x) === 3);
    const request = await h.ctx.api('paid', 'POST', '/api/hr/leave', { json: { leave_type_id: type, start_date: day, end_date: day, reason: 'Family' } });
    assert.equal(request.status, 201, JSON.stringify(request.body));
    await call('hr', 'PUT', '/features/leave', { enabled: false });
    assert.ok(!(await me('paid')).features.includes('leave'));
    await call('paid', 'GET', '/leave', undefined, 403);
    await call('hr', 'GET', '/leave/calendar?from=2026-01-01&to=2026-01-31', undefined, 403);
    await call('hr', 'PUT', '/features/leave', { enabled: true, category_ids: [h.by('employment_categories', 'FULL_TIME')] });
    await call('paid', 'GET', '/leave', undefined, 403); // not eligible
    await call('manager', 'GET', '/leave');
    await call('hr', 'PUT', '/features/leave', { enabled: true });
    assert.equal((await call('paid', 'GET', `/leave?year=${day.slice(0, 4)}`)).requests.length, 1, 'records are kept');
    // Only administrators manage accounts, email and the audit log; employees and managers change no settings.
    await call('hr', 'GET', '/audit', undefined, 403);
    await call('hr', 'GET', '/smtp', undefined, 403);
    await call('hr', 'POST', '/api/users', { name: 'X', email: 'x@x.test', role: 'admin' }, 403);
    await call('manager', 'PUT', '/features/leave', { enabled: false }, 403);
    assert.ok((await call('admin', 'GET', '/audit?entity=feature')).length >= 3);
  });
});
