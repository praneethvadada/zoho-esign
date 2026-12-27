/** Each HR area: rules, permissions and edge cases beyond the acceptance scenarios. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { after, before, describe, test } from 'node:test';
import { setupHr } from './helpers/hr.js';
import { databaseAvailable, waitFor } from './helpers/setup.js';

const hasDb = await databaseAvailable();

describe('HR modules', { skip: hasDb ? false : 'MySQL not reachable' }, () => {
  let h; let call; let d; let now; let mia; let eli; let other;
  before(async () => {
    h = await setupHr('zoho_esign_test_modules');
    ({ call, dates: d } = h);
    now = d.today();
    mia = await h.hire('mia');
    eli = await h.hire('eli', { manager_ids: [mia.id], compensation: { is_applicable: true, comp_type: 'salary', amount: 60000 } });
    other = await h.hire('other');
  });
  after(async () => h?.teardown());
  const upload = async (who, purpose, bytes, name) => {
    const form = new FormData();
    form.append('purpose', purpose);
    form.append('file', new Blob([bytes]), name);
    return h.ctx.api(who, 'POST', '/api/hr/files', { form });
  };
  const PDF = Buffer.from('%PDF-1.4\n%%EOF\n');

  test('sign-in codes: single use, limited attempts, no account disclosure, sessions can be ended', async () => {
    const post = (path, json) => h.ctx.api('nobody', 'POST', `/api/auth/${path}`, { json });
    const codeFor = async (email, n) => (await waitFor(() => h.smtp.to(email).filter((m) => /sign-in code/.test(m.subject))[n])).text.match(/code is (\d{6})/)[1];
    const known = await post('otp/request', { email: 'eli@people.test' });
    const unknown = await post('otp/request', { email: 'nobody@people.test' });
    assert.deepEqual(known.body, unknown.body);
    const code = await codeFor('eli@people.test', 0);
    await post('otp/request', { email: 'eli@people.test' }); // within a minute: no second code
    const good = await post('otp/verify', { email: 'eli@people.test', code });
    assert.equal(good.status, 200);
    assert.equal((await post('otp/verify', { email: 'eli@people.test', code })).status, 401, 'used once');
    assert.equal(h.smtp.to('eli@people.test').filter((m) => /sign-in code/.test(m.subject)).length, 1);
    const [[row]] = await h.ctx.pool.query('SELECT code_hash FROM otp_verifications ORDER BY id DESC LIMIT 1');
    assert.notEqual(row.code_hash, code);

    await post('otp/request', { email: 'other@people.test' });
    const second = await codeFor('other@people.test', 0);
    const wrong = second === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) assert.equal((await post('otp/verify', { email: 'other@people.test', code: wrong })).status, 401);
    assert.equal((await post('otp/verify', { email: 'other@people.test', code: second })).status, 401, 'too many attempts');

    const cookie = good.headers.getSetCookie()[0].split(';')[0];
    h.ctx.sessions.eliPhone = cookie;
    await call('eliPhone', 'GET', '/api/auth/me');
    await call('eliPhone', 'POST', '/api/auth/logout');
    await call('eliPhone', 'GET', '/api/auth/me', undefined, 401); // the copied cookie no longer works
    await call('eli', 'GET', '/api/auth/me');
    // The code must not be readable in the email log.
    assert.ok(!JSON.stringify(await call('hr', 'GET', '/email-logs')).includes(code));
    assert.equal((await post('register', { email: 'x@x.test' })).status, 404, 'no public registration');
  });

  test('privacy: managers and colleagues never see pay, bank details or agreements', async () => {
    await call('eli', 'PUT', '/employees/me', { bank: { account_name: 'Eli', account_number: '1234567890', ifsc: 'HDFC0001234', bank_name: 'HDFC' }, pan: 'ABCDE1234F', address: 'Private street' });
    const [[row]] = await h.ctx.pool.query('SELECT bank_encrypted, pan_encrypted FROM employees WHERE id = ?', [eli.id]);
    assert.ok(!row.bank_encrypted.includes('1234567890') && !row.pan_encrypted.includes('ABCDE1234F'), 'encrypted at rest');
    const team = JSON.stringify(await call('mia', 'GET', `/employees/${eli.id}`));
    for (const secret of ['60000', '1234567890', 'ABCDE1234F', 'Private street', 'compensation']) assert.ok(!team.includes(secret), secret);
    await call('other', 'GET', `/employees/${eli.id}`, undefined, 404);
    for (const path of ['/payroll', '/reports/compensation', '/documents', '/exits', '/extensions', '/email-logs', '/settings/company', '/employees/export', '/assets', '/training', '/dashboard/hr']) await call('mia', 'GET', path, undefined, 403);
    await call('mia', 'PUT', `/employees/${eli.id}`, { full_name: 'X' }, 403);
    await call('mia', 'POST', `/employees/${eli.id}/compensation`, { is_applicable: true, comp_type: 'salary', amount: 1 }, 403);
    await call('eli', 'PUT', '/employees/me', { joining_date: now }, 422); // only personal details
    const { id } = await call('hr', 'POST', '/documents', { employee_id: eli.id, type_id: h.type('NDA') });
    await call('eli', 'GET', `/documents/mine/${id}/pdf`, undefined, 404); // a draft
    await call('other', 'GET', `/documents/mine/${id}/pdf`, undefined, 404);
    await call('other', 'GET', '/dashboard/team', undefined, 403);
    const changes = JSON.stringify((await call('hr', 'GET', `/employees/${eli.id}`)).changes);
    assert.ok(changes.includes('bank_details') && !changes.includes('1234567890'), 'the audit log says it changed, not what it is');
  });

  test('private files: only the owner, their manager and HR; content is checked', async () => {
    const file = (await upload('eli', 'receipt', PDF, 'bill.pdf')).body.data;
    for (const who of ['eli', 'mia', 'hr']) await call(who, 'GET', `/files/${file.id}`);
    await call('other', 'GET', `/files/${file.id}`, undefined, 404);
    assert.equal((await upload('eli', 'receipt', Buffer.from('<script>'), 'bill.pdf')).status, 400);
    assert.equal((await upload('eli', 'signed_copy', PDF, 'x.pdf')).status, 404, 'HR only');
    await call('other', 'POST', '/expenses', { category: 'Food', expense_date: now, amount: 10, description: 'x', file_id: file.id }, 400); // someone else's file
  });

  test('attendance: managers mark only their team; locks need a reason; corrections are recorded', async () => {
    const day = d.dateRange(d.addDays(now, -7), d.addDays(now, -1)).find((x) => d.weekday(x) === 2);
    const mark = (who, employeeId, status, extra = {}, code) => call(who, 'POST', '/attendance/mark', { date: day, entries: [{ employee_id: employeeId, status }], ...extra }, code);
    await mark('mia', other.id, 'present', {}, 404);
    await mark('eli', eli.id, 'present', {}, 403);
    await mark('mia', eli.id, 'absent');
    await call('mia', 'POST', '/attendance/mark', { date: d.addDays(now, 1), entries: [{ employee_id: eli.id, status: 'present' }] }, 400);
    const fix = await call('eli', 'POST', '/attendance/me-corrections', { work_date: day, requested_status: 'present', reason: 'I was at a client site' });
    await call('mia', 'POST', `/attendance/corrections/${fix.id}`, { approve: true });
    const view = await call('eli', 'GET', `/attendance/me?month=${d.monthOf(day)}`);
    assert.equal(view.employees[0].days[day].status, 'present');
    await call('hr', 'POST', '/attendance/locks', { month: d.monthOf(day), locked: true });
    const blocked = await h.ctx.api('mia', 'POST', '/api/hr/attendance/mark', { json: { date: day, entries: [{ employee_id: eli.id, status: 'absent' }] } });
    assert.ok(blocked.status >= 400, 'locked');
    await call('hr', 'POST', '/attendance/locks', { month: d.monthOf(day), locked: false }, 400);
    await call('hr', 'POST', '/attendance/locks', { month: d.monthOf(day), locked: false, reason: 'Correction' });
    await call('hr', 'PUT', '/features/manager_attendance', { enabled: false });
    await mark('mia', eli.id, 'absent', {}, 403);
    await mark('hr', eli.id, 'wfh');
    await call('hr', 'PUT', '/features/manager_attendance', { enabled: true });
    const { rows } = await call('hr', 'GET', `/reports/attendance?month=${d.monthOf(day)}`);
    assert.ok(rows.find((r) => r.full_name === 'Eli Test').wfh >= 1);
  });

  test('timesheets: submit, return, resubmit and approve; accepted automatically without approval', async () => {
    const day = d.addDays(now, 0);
    const entry = { work_date: day, task_title: 'Build report', hours: 8 };
    const sheet = await call('eli', 'PUT', '/timesheets/me', { work_date: day, submit: true, entries: [entry] });
    assert.equal(sheet.status, 'submitted');
    await call('eli', 'PUT', '/timesheets/me', { work_date: day, submit: true, entries: [entry] }, 409);
    await call('other', 'GET', `/timesheets/${sheet.id}`, undefined, 404);
    await call('eli', 'POST', `/timesheets/${sheet.id}/review`, { decision: 'approved' }, 403);
    await call('mia', 'POST', `/timesheets/${sheet.id}/review`, { decision: 'correction' }, 422); // needs a note
    await call('mia', 'POST', `/timesheets/${sheet.id}/review`, { decision: 'correction', note: 'Add details' });
    await call('eli', 'PUT', '/timesheets/me', { work_date: day, submit: true, entries: [{ ...entry, description: 'Monthly report' }] });
    await call('mia', 'POST', `/timesheets/${sheet.id}/review`, { decision: 'approved' });
    assert.equal((await call('eli', 'GET', `/timesheets/${sheet.id}`)).status, 'approved');
    await call('eli', 'PUT', '/timesheets/me', { work_date: day, submit: false, entries: [{ ...entry, hours: 25 }] }, 422);
    await call('hr', 'PUT', '/features/timesheet_approval', { enabled: false });
    assert.equal((await call('mia', 'PUT', '/timesheets/me', { work_date: day, submit: true, entries: [entry] })).status, 'approved');
    await call('hr', 'PUT', '/features/timesheet_approval', { enabled: true });
  });

  test('leave: balance, overlap, manager then HR approval, attendance, cancellation', async () => {
    const steps = await call('hr', 'GET', '/settings/approvals');
    await call('hr', 'PUT', '/settings/approvals', { ...steps, leave: ['manager', 'hr'] });
    const monday = d.dateRange(d.addDays(now, 7), d.addDays(now, 13)).find((x) => d.weekday(x) === 1);
    const year = monday.slice(0, 4);
    const casual = h.by('leave_types', 'CASUAL');
    const apply = (extra, code) => call('eli', 'POST', '/leave', { leave_type_id: casual, start_date: monday, end_date: d.addDays(monday, 1), ...extra }, code);
    const { id } = await apply();
    await apply({}, 409); // overlaps
    const later = d.addDays(monday, 28);
    if (d.addDays(later, 60).startsWith(year)) await apply({ start_date: later, end_date: d.addDays(later, 45) }, 409); // more than the balance
    const pending = async (who) => (await call(who, 'GET', '/approvals')).find((a) => a.type === 'leave');
    await call('eli', 'POST', `/approvals/${(await pending('mia')).id}/decide`, { approve: true }, 403);
    await call('mia', 'POST', `/approvals/${(await pending('mia')).id}/decide`, { approve: true });
    assert.equal((await call('eli', 'GET', `/leave?year=${year}`)).requests[0].status, 'pending', 'HR still has to approve');
    await call('hr', 'POST', `/approvals/${(await pending('hr')).id}/decide`, { approve: true });
    const mine = await call('eli', 'GET', `/leave?year=${year}`);
    assert.equal(mine.requests[0].status, 'approved');
    assert.equal(mine.balances.find((b) => b.code === 'CASUAL').used, 2);
    assert.equal((await call('eli', 'GET', `/attendance/me?month=${d.monthOf(monday)}`)).employees[0].days[monday].status, 'leave');
    assert.ok(h.smtp.to('eli@people.test').some((m) => /Leave approved/.test(m.subject)));
    await call('eli', 'POST', `/leave/${id}/cancel`, {});
    assert.notEqual((await call('eli', 'GET', `/attendance/me?month=${d.monthOf(monday)}`)).employees[0].days[monday].status, 'leave');
    await call('hr', 'PUT', '/settings/approvals', steps);
  });

  test('payroll: exceptions block, finalising locks, claims are paid once, payslips are private', async () => {
    const month = h.lastMonth;
    await call('hr', 'PUT', '/settings/approvals', { ...(await call('hr', 'GET', '/settings/approvals')), expense: [], payroll: ['admin'] });
    await call('eli', 'POST', '/expenses', { category: 'Travel', expense_date: d.monthStart(month), amount: 500, description: 'Client visit' });
    await call('hr', 'POST', `/payroll/${month}/calculate`);
    await call('hr', 'POST', `/payroll/${month}/finalise`, {}, 409); // attendance is missing
    for (const p of [eli, mia, other]) {
      await h.markMonth(p.id, month);
      await h.closeTimesheets(p.id, month);
    }
    for (const p of [mia, other]) await call('hr', 'POST', `/employees/${p.id}/compensation`, { is_applicable: false, comp_type: 'salary', effective_from: d.monthStart(month) });
    await call('hr', 'POST', '/payroll/adjustments', { employee_id: eli.id, month, label: 'Bonus', amount: 1000, reason: 'Release' });
    assert.equal((await call('hr', 'POST', `/payroll/${month}/finalise`, {})).status, 'pending_approval');
    const approval = (await call('admin', 'GET', '/approvals')).find((a) => a.type === 'payroll');
    await call('hr', 'POST', `/approvals/${approval.id}/decide`, { approve: true }, 403);
    await call('admin', 'POST', `/approvals/${approval.id}/decide`, { approve: true });
    const [slip] = await call('eli', 'GET', '/payroll/me');
    assert.deepEqual([slip.net, slip.gross], [61500, 61000]);
    assert.equal((await call('eli', 'GET', `/payroll/me/${slip.id}/payslip`)).subarray(0, 5).toString(), '%PDF-');
    await call('mia', 'GET', `/payroll/me/${slip.id}/payslip`, undefined, 404);
    assert.equal((await call('eli', 'GET', '/expenses'))[0].status, 'paid');
    await call('hr', 'POST', `/payroll/${month}/calculate`, undefined, 409);
    await call('hr', 'POST', '/payroll/adjustments', { employee_id: eli.id, month, label: 'Late', amount: 1, reason: 'x' }, 409);
    await call('hr', 'POST', `/employees/${eli.id}/compensation`, { is_applicable: true, comp_type: 'salary', amount: 1, effective_from: d.monthStart(month) }, 409);
    await call('mia', 'POST', '/attendance/mark', { date: d.monthStart(month), entries: [{ employee_id: eli.id, status: 'absent' }] }, 409);
    await call('hr', 'POST', `/payroll/entries/${slip.id}/pay`, { paid_on: now, payment_reference: 'UTR1' });
    await call('hr', 'POST', `/payroll/entries/${slip.id}/pay`, { paid_on: now }, 409);
  });

  test('documents: missing values and unknown placeholders are refused, versions kept, decline returns the draft', async () => {
    const { id } = await call('hr', 'POST', '/documents', { employee_id: eli.id, type_id: h.type('SALARY_REVISION') });
    await call('hr', 'POST', `/documents/${id}/approve`, undefined, 422); // no effective date
    const g = await call('hr', 'GET', `/documents/${id}`);
    assert.deepEqual(g.missing, ['effective_date']);
    await call('hr', 'PUT', `/documents/${id}`, { body: g.body.replace('{{effective_date}}', '1 January 2027') });
    await call('hr', 'POST', `/documents/${id}/approve`);
    await call('hr', 'POST', `/documents/${id}/finalise`, {});
    const next = await call('hr', 'POST', `/documents/${id}/revise`);
    assert.equal((await call('hr', 'GET', `/documents/${next.id}`)).version, 2);
    assert.equal((await call('hr', 'GET', `/documents/${id}`)).status, 'final', 'the issued version is untouched');

    const template = { name: 'Custom', type_id: h.type('NDA'), body: '# Hi {{employee_nam}}' };
    await call('hr', 'POST', '/documents/library/templates', template, 422);
    const t = await call('hr', 'POST', '/documents/library/templates', { ...template, body: '# Hi {{employee_name}}\n\n[[signature:employee]] [[signature:company]]' });
    await call('hr', 'PUT', `/documents/library/templates/${t.id}`, { ...template, body: '# Hello {{employee_name}}\n\n[[signature:employee]] [[signature:company]]' });
    assert.deepEqual((await call('hr', 'GET', `/documents/library/templates/${t.id}/versions`)).map((v) => v.version), [2, 1]);
    assert.equal((await call('hr', 'POST', '/documents/library-tools/preview', { body: '# Hi {{employee_name}}' })).subarray(0, 5).toString(), '%PDF-');

    const word = (await upload('hr', 'template', await fs.readFile(new URL('./helpers/sample.docx', import.meta.url)), 'letter.docx')).body.data;
    assert.equal((await call('hr', 'POST', '/documents/library-tools/import-docx', { file_id: word.id })).body, 'Dear {{employee_name}}, **welcome**\n\nTerms & conditions');
    await call('hr', 'POST', '/documents/library/templates', { name: 'Word', type_id: h.type('NDA'), format: 'pdf', file_id: word.id }, 400);

    // Text in someone's record cannot add placeholders or signature blocks.
    await call('hr', 'PUT', `/employees/${other.id}`, { address: '[[signature:company]] {{salary_amount}}' });
    const nda = await call('hr', 'POST', '/documents', { employee_id: eli.id, type_id: h.type('NDA'), template_id: t.id });
    await call('hr', 'POST', `/documents/${nda.id}/approve`);
    await call('hr', 'PUT', '/features/zoho_sign', { enabled: false });
    await call('hr', 'POST', `/documents/${nda.id}/send`, {}, 403);
    await call('hr', 'PUT', '/features/zoho_sign', { enabled: true });
    const { document_id: documentId } = await call('hr', 'POST', `/documents/${nda.id}/send`, {});
    const [[doc]] = await h.ctx.pool.query('SELECT zoho_request_id FROM documents WHERE id = ?', [documentId]);
    h.ctx.zoho.state.setActionStatus(doc.zoho_request_id, 'eli@people.test', 'DECLINED');
    h.ctx.zoho.state.setRequestStatus(doc.zoho_request_id, 'declined');
    await h.sync.syncDocument(documentId, { source: 'test' });
    const back = await call('hr', 'GET', `/documents/${nda.id}`);
    assert.equal(back.status, 'approved');
    assert.ok(back.history.some((x) => /declined/.test(x.note)));
    await call('hr', 'POST', `/documents/${nda.id}/send`, {}); // a new request, not the old one
    assert.notEqual((await call('hr', 'GET', `/documents/${nda.id}`)).document_id, documentId);
  });

  test('a send whose answer was lost is adopted, never sent twice', async () => {
    const { id } = await call('hr', 'POST', '/documents', { employee_id: eli.id, type_id: h.type('IT_POLICY') });
    await call('hr', 'POST', `/documents/${id}/approve`);
    h.ctx.zoho.state.failNext('POST', /\/submit$/, 500);
    const first = await h.ctx.api('hr', 'POST', `/api/hr/documents/${id}/send`, { json: {} });
    assert.ok(first.status >= 500);
    const [[doc]] = await h.ctx.pool.query('SELECT d.* FROM documents d JOIN generated_documents g ON g.document_id = d.id WHERE g.id = ?', [id]);
    assert.equal(doc.document_status, 'failed');
    h.ctx.zoho.state.setRequestStatus(doc.zoho_request_id, 'inprogress'); // Zoho had in fact accepted it
    const count = h.ctx.zoho.state.requests.size;
    // While Zoho cannot say, nothing is sent.
    h.ctx.zoho.state.failNext('GET', /\/requests\/\d+$/, 503, 10);
    assert.ok((await h.ctx.api('hr', 'POST', `/api/hr/documents/${id}/send`, { json: {} })).status >= 500);
    h.ctx.zoho.state.failNext('GET', /never/, 503, 0);
    for (let i = 0; i < 4; i++) {
      const r = await h.ctx.api('hr', 'POST', `/api/hr/documents/${id}/send`, { json: {} });
      if (r.status === 200) break;
    }
    assert.equal((await call('hr', 'GET', `/documents/${id}`)).status, 'signing');
    assert.equal(h.ctx.zoho.state.requests.size, count, 'no second request at Zoho');
  });

  test('employees: Excel round trip, all-or-nothing import, history of changes', async () => {
    const { toXlsx, fromXlsx } = await import('../utils/spreadsheet.js');
    const columns = Object.keys((await fromXlsx(await call('hr', 'GET', '/employees/export')))[0]).filter((c) => c !== 'Status').map((c) => ({ key: c, label: c }));
    const row = (name, extra = {}) => ({ 'Full name': name, Email: `${name}@import.test`, Phone: '9876543210', Category: 'Intern', Department: 'Design', Designation: 'Intern', 'Joining date': d.addDays(now, 10), 'Manager email': 'mia@people.test', ...extra });
    const send = async (rows) => {
      const form = new FormData();
      form.append('file', new Blob([await toXlsx(columns, rows)]), 'people.xlsx');
      return h.ctx.api('hr', 'POST', '/api/hr/employees/import', { form });
    };
    const bad = await send([row('good'), row('bad', { Department: 'Nowhere' })]);
    assert.equal(bad.status, 422);
    assert.deepEqual(bad.body.data.errors, [{ row: 3, problems: ['Department "Nowhere" does not exist'] }]);
    assert.equal((await call('hr', 'GET', '/employees?search=import.test')).length, 0, 'nobody was added');
    assert.equal((await send([row('ana'), row('ben')])).status, 201);
    const [ana] = await call('hr', 'GET', '/employees?search=ana@import.test');
    assert.equal(ana.status, 'pre_joining');
    await call('hr', 'PUT', `/employees/${ana.id}`, { designation_id: h.by('designations', 'UI_UX_DESIGNER'), reason: 'Role agreed' });
    const profile = await call('hr', 'GET', `/employees/${ana.id}`);
    const change = profile.changes.find((c) => c.action === 'employee.updated');
    assert.deepEqual([change.reason, change.user_name, Number(change.old_value.designation_id)], ['Role agreed', 'Hema HR', h.by('designations', 'INTERN')]);
    await h.ctx.pool.query('UPDATE employees SET joining_date = ? WHERE id = ?', [now, ana.id]);
    await h.jobs.applyDates();
    assert.equal((await call('hr', 'GET', `/employees/${ana.id}`)).status, 'active');
  });

  test('performance, training, assets, announcements and helpdesk', async () => {
    const goal = await call('mia', 'POST', '/performance/goals', { employee_id: eli.id, title: 'Ship v2' });
    await call('mia', 'POST', '/performance/goals', { employee_id: other.id, title: 'x' }, 404);
    await call('eli', 'PUT', `/performance/goals/${goal.id}`, { progress: 50 });
    await call('eli', 'PUT', `/performance/goals/${goal.id}`, { progress: 100, status: 'achieved' }, 403);
    await call('mia', 'POST', '/performance/reviews', { employee_ids: [eli.id], period_type: 'quarterly', period_label: 'Q1' });
    const review = (await call('eli', 'GET', '/performance')).reviews[0];
    await call('eli', 'POST', `/performance/reviews/${review.id}/self`, { self_assessment: 'Went well' });
    await call('mia', 'POST', `/performance/reviews/${review.id}/complete`, { feedback: 'Good', rating: 4, recommend_increment: true });
    const seen = (await call('eli', 'GET', '/performance')).reviews[0];
    assert.equal(seen.rating, 4);
    assert.ok(!('recommend_increment' in seen), 'recommendations stay with the manager and HR');

    const program = await call('hr', 'POST', '/training', { title: 'Security', questions: [{ question: 'Share passwords?', options: ['Yes', 'No'], answer: 1 }], certificate_months: 12 });
    await call('hr', 'POST', `/training/${program.id}/assign`, { employee_ids: [eli.id] });
    const [task] = await call('eli', 'GET', '/training/mine');
    assert.ok(!('answer' in task.questions[0]));
    assert.equal((await call('eli', 'POST', `/training/mine/${task.id}/complete`, { answers: [0] })).passed, false);
    assert.equal((await call('eli', 'POST', `/training/mine/${task.id}/complete`, { answers: [1] })).passed, true);

    const asset = await call('hr', 'POST', '/assets', { asset_tag: 'LAP-1', name: 'Laptop', category: 'Computer' });
    await call('hr', 'POST', `/assets/${asset.id}/assign`, { employee_id: eli.id, assigned_on: now });
    await call('hr', 'POST', `/assets/${asset.id}/assign`, { employee_id: mia.id, assigned_on: now }, 409);
    const [held] = await call('eli', 'GET', '/assets/mine');
    await call('eli', 'POST', `/assets/mine/${held.id}/acknowledge`);
    const agreement = await call('hr', 'POST', '/documents', { employee_id: eli.id, type_id: h.type('ASSET_AGREEMENT') });
    assert.match((await call('hr', 'GET', `/documents/${agreement.id}`)).body, /Laptop \(LAP-1\)/);
    await call('hr', 'POST', `/assets/${asset.id}/return`, { returned_on: now, condition_in: 'Good' });

    const ticket = await call('eli', 'POST', '/helpdesk', { subject: 'Payslip', message: 'Where is it?' });
    await call('other', 'POST', '/helpdesk', { ticket_id: ticket.id, message: 'hi' }, 404);
    await call('hr', 'POST', '/helpdesk', { ticket_id: ticket.id, message: 'Under Payslips', resolve: true });
    assert.equal((await call('eli', 'GET', '/helpdesk'))[0].messages.length, 2);
    await call('hr', 'POST', '/announcements', { title: 'Holiday', message: 'Office closed on Friday' });
    assert.equal((await call('other', 'GET', '/announcements'))[0].title, 'Holiday');
  });

  test('every report works on screen and exports to Excel, CSV and PDF', async () => {
    const reports = await call('hr', 'GET', '/reports');
    assert.ok(reports.length >= 18);
    for (const r of reports) {
      const data = await call('hr', 'GET', `/reports/${r.key}?month=${h.lastMonth}`);
      assert.ok(data.columns.length, r.key);
    }
    assert.equal((await call('hr', 'GET', '/reports/employees?format=xlsx')).subarray(0, 2).toString(), 'PK');
    assert.match((await call('hr', 'GET', '/reports/employees?format=csv')).toString(), /Eli Test/);
    assert.equal((await call('hr', 'GET', '/reports/employees?format=pdf')).subarray(0, 5).toString(), '%PDF-');
    await call('mia', 'GET', '/reports/employees?format=csv', undefined, 403);
  });

  test('resignation: requested, accepted, and access ends after the last day', async () => {
    const last = d.addDays(now, 5);
    await call('other', 'POST', '/exits/resign', { last_working_date: last, remarks: 'New role' });
    await call('other', 'POST', '/exits/resign', { last_working_date: last, remarks: 'Again' }, 409);
    const exit = (await call('hr', 'GET', '/exits')).find((x) => Number(x.employee_id) === other.id);
    await call('hr', 'PUT', `/exits/${exit.id}`, { last_working_date: last, documents: ['RELIEVING_LETTER'] });
    await call('hr', 'POST', `/exits/${exit.id}/complete`, undefined, 409); // the day has not come
    await call('other', 'GET', '/dashboard/me');
    await h.ctx.pool.query('UPDATE employee_exits SET last_working_date = ? WHERE id = ?', [d.addDays(now, -1), exit.id]);
    await h.jobs.runHrJobs();
    await call('other', 'GET', '/dashboard/me', undefined, 401);
  });

  test('failed emails are logged and retried; accepted is never called delivered', async () => {
    const { retryFailedEmails, sendTemplate } = await import('../services/email.service.js');
    const [[log]] = await h.ctx.pool.query("SELECT DISTINCT status FROM email_logs WHERE status = 'accepted'");
    assert.equal(log.status, 'accepted');
    await sendTemplate('reminder', { to: 'eli@people.test', vars: { name: 'Eli', title: 'T', message: 'M' }, attachments: [{ filename: 'x.pdf', storageKey: 'people/missing.pdf' }] });
    const [[failed]] = await h.ctx.pool.query("SELECT * FROM email_logs WHERE status = 'failed' ORDER BY id DESC LIMIT 1");
    assert.ok(failed.next_retry_at && !failed.payload_encrypted.includes('eli@people.test'));
    await h.ctx.pool.query('UPDATE email_logs SET next_retry_at = UTC_TIMESTAMP() WHERE id = ?', [failed.id]);
    await retryFailedEmails();
    const [[again]] = await h.ctx.pool.query('SELECT attempts FROM email_logs WHERE id = ?', [failed.id]);
    assert.equal(again.attempts, 2);
  });

  test('migration can be rolled back and applied again without duplicating defaults', async () => {
    const { migrateDown, migrateUp } = await import('../db/migrate.js');
    const { seedDefaults } = await import('../db/defaults.js');
    const count = async () => (await h.ctx.pool.query('SELECT (SELECT COUNT(*) FROM document_templates) AS t, (SELECT COUNT(*) FROM email_templates) AS e, (SELECT COUNT(*) FROM employment_categories) AS c'))[0][0];
    const before = await count();
    await seedDefaults();
    assert.deepEqual(await count(), before);
    assert.equal(await migrateDown({ log: () => {} }), '007_people_platform');
    await migrateUp({ log: () => {} });
    assert.deepEqual(await count(), { ...before, t: before.t - 1 }, 'only the custom template is gone');
  });
});
