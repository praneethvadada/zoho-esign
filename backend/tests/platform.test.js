/**
 * Signing inside your account (an HR platform where everyone logs in):
 * administrators add people, employees sign from "My documents".
 * Real app + MySQL + mock Zoho, with no email server at all.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { SIGNED_PDF } from './helpers/mockZoho.js';
import { PASSWORD, databaseAvailable, setupIntegration, waitFor } from './helpers/setup.js';

const hasDb = await databaseAvailable();

describe('signing inside your account', { skip: hasDb ? false : 'MySQL not reachable (run docker compose up -d mysql)' }, () => {
  let ctx;
  let sync;
  let documentId;
  let requestId;
  let signers;
  let asha;
  let ravi;

  before(async () => {
    ctx = await setupIntegration({
      dbName: 'zoho_esign_test_platform',
      env: { ZOHO_SIGN_EMBEDDED_SIGNING: 'true', ZOHO_SIGN_AADHAAR_DEFAULT: 'true', APP_NAME: 'Acme People', SMTP_HOST: '' },
    });
    sync = await import('../modules/zoho-sign/zohoSign.sync.js');
  });
  after(async () => {
    if (ctx) await ctx.teardown();
  });

  const me = (name, method, path = '', json) => ctx.api(name, method, `/api/me/signing${path}`, { json });

  test('administrators add people; nobody else can', async () => {
    const add = (name, body) => ctx.api(name, 'POST', '/api/users', { json: body });
    const r1 = await add('admin', { name: 'Asha Employee', email: 'Asha@Acme.test', role: 'employee', password: PASSWORD });
    assert.equal(r1.status, 201, JSON.stringify(r1.body));
    assert.deepEqual(
      { email: r1.body.data.email, role: r1.body.data.role, is_active: r1.body.data.is_active },
      { email: 'asha@acme.test', role: 'employee', is_active: true },
    );
    assert.equal('password_hash' in r1.body.data, false);
    asha = r1.body.data;
    ravi = (await add('admin', { name: 'Ravi Employee', email: 'ravi@acme.test', role: 'employee', password: PASSWORD })).body.data;

    assert.equal((await add('admin', { name: 'Again', email: 'asha@acme.test', role: 'employee', password: PASSWORD })).status, 409);
    assert.equal((await add('admin', { name: 'Short', email: 'short@acme.test', role: 'employee', password: 'short' })).status, 422);
    assert.equal((await add('sender', { name: 'X', email: 'x@acme.test', role: 'admin', password: PASSWORD })).status, 403);
    assert.equal((await ctx.api('sender', 'GET', '/api/users')).status, 403);

    const [adminRow] = (await ctx.api('admin', 'GET', '/api/users')).body.data.filter((u) => u.role === 'admin');
    const self = await ctx.api('admin', 'PATCH', `/api/users/${adminRow.id}`, { json: { is_active: false } });
    assert.equal(self.status, 409, 'an administrator cannot lock themselves out');

    Object.assign(ctx.users, { asha: { email: 'asha@acme.test' }, ravi: { email: 'ravi@acme.test' } });
    await ctx.login('asha');
    await ctx.login('ravi');
  });

  test('an employee can only see their own documents to sign', async () => {
    const who = await ctx.api('asha', 'GET', '/api/auth/me');
    assert.deepEqual(who.body.data.permissions, []);
    assert.equal(who.body.data.app_name, 'Acme People');
    assert.equal((await ctx.api('asha', 'GET', '/api/documents')).status, 403);
    assert.equal((await ctx.api('asha', 'POST', '/api/documents/upload')).status, 403);
    assert.equal((await ctx.api('asha', 'GET', '/api/users/directory')).status, 403);
    const mine = await me('asha', 'GET');
    assert.deepEqual([mine.body.data, mine.body.pending], [[], 0]);

    const dir = await ctx.api('sender', 'GET', '/api/users/directory');
    assert.ok(dir.body.data.some((p) => p.email === 'asha@acme.test' && p.name === 'Asha Employee'));
    assert.ok(dir.body.data.every((p) => Object.keys(p).sort().join() === 'email,name'), 'the directory holds names and emails only');
  });

  test('without email, sending is refused only for signers who have no account', async () => {
    const up = await ctx.uploadPdf('sender', { documentName: 'Offer letter' });
    documentId = up.body.data[0].id;
    const put = (list) => ctx.api('sender', 'PUT', `/api/documents/${documentId}/signers`, { json: { is_sequential: true, signers: list } });
    let res = await put([
      { recipient_name: 'Asha Employee', recipient_email: 'asha@acme.test', signing_order: 1, action_type: 'SIGN' },
      { recipient_name: 'Ravi Employee', recipient_email: 'ravi@acme.test', signing_order: 2, action_type: 'SIGN' },
      { recipient_name: 'Guest', recipient_email: 'guest@example.com', signing_order: 3, action_type: 'SIGN' },
    ]);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    signers = res.body.data;
    const field = (s, x) => ({ signer_id: s.id, field_type: 'SIGNATURE', field_position: { page: 0, x, y: 650, width: 120, height: 40 } });
    const fields = (list) => ctx.api('sender', 'PUT', `/api/documents/${documentId}/fields`, { json: { pages: [{ width: 612, height: 792 }], fields: list } });
    assert.equal((await fields(signers.map((s, i) => field(s, 60 + i * 160)))).status, 200);

    const refused = await ctx.api('sender', 'POST', `/api/documents/${documentId}/send-for-signature`, { json: { email_subject: 'Your offer letter', email_reminders: false } });
    assert.equal(refused.status, 422);
    assert.match(JSON.stringify(refused.body), /guest@example\.com has no account here/);
    assert.doesNotMatch(JSON.stringify(refused.body), /asha@acme\.test/);

    res = await put(signers.slice(0, 2).map(({ id, recipient_name, recipient_email, signing_order, action_type }) => ({ id, recipient_name, recipient_email, signing_order, action_type })));
    signers = res.body.data;
    assert.equal((await fields(signers.map((s, i) => field(s, 60 + i * 160)))).status, 200);
    const sent = await ctx.api('sender', 'POST', `/api/documents/${documentId}/send-for-signature`, { json: { email_subject: 'Your offer letter', email_reminders: false } });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.data.signing_mode, 'embedded');
    [[{ zoho_request_id: requestId }]] = await ctx.pool.query('SELECT zoho_request_id FROM documents WHERE id = ?', [documentId]);

    const details = await ctx.api('sender', 'GET', `/api/documents/${documentId}`);
    assert.deepEqual(details.body.data.signers.map((s) => s.has_account), [true, true]);
  });

  test('the first signer is told in their account and sees the document ready to sign', async () => {
    const notes = await waitFor(async () => {
      const r = await ctx.api('asha', 'GET', '/api/notifications');
      return r.body.data.find((n) => n.type === 'signature_requested');
    });
    assert.equal(notes.title, 'Please sign "Offer letter"');
    assert.equal(notes.document_id, documentId);
    assert.equal((await ctx.api('ravi', 'GET', '/api/notifications')).body.data.length, 0, 'Ravi signs second');

    const mine = await me('asha', 'GET');
    assert.equal(mine.body.pending, 1);
    assert.deepEqual(
      (({ document_name, sender_name, signing_method, state, can_download_signed }) => ({ document_name, sender_name, signing_method, state, can_download_signed }))(mine.body.data[0]),
      { document_name: 'Offer letter', sender_name: 'sender', signing_method: 'aadhaar', state: 'ready', can_download_signed: false },
    );
    assert.doesNotMatch(JSON.stringify(mine.body), /zoho/i);
    assert.equal((await me('ravi', 'GET')).body.data[0].state, 'waiting');

    const [[activity]] = await ctx.pool.query("SELECT description, metadata FROM document_activity_logs WHERE document_id = ? AND activity_type = 'signer_invited'", [documentId]);
    assert.match(activity.description, /Asha Employee <asha@acme\.test> in their account$/);
  });

  test('people can open only their own signing, and only when it is their turn', async () => {
    const ashaSigner = signers[0].id;
    const raviSigner = signers[1].id;
    assert.equal((await me('ravi', 'POST', `/${ashaSigner}/session`)).status, 404, "someone else's document");
    assert.equal((await me('sender', 'POST', `/${ashaSigner}/session`)).status, 404, 'the sender is not the signer');
    assert.equal((await me('ravi', 'POST', `/${ashaSigner}/refresh`)).status, 404);
    const early = await me('ravi', 'POST', `/${raviSigner}/session`);
    assert.equal(early.status, 409);
    assert.equal(early.body.error.code, 'NOT_READY');
    assert.equal((await ctx.api('anonymous', 'GET', '/api/me/signing')).status, 401);

    const session = await me('asha', 'POST', `/${ashaSigner}/session`);
    assert.equal(session.status, 200, JSON.stringify(session.body));
    assert.match(session.body.data.sign_url, /^https:\/\/sign\.mock\.test\/embedded\//);
    assert.equal(session.headers.get('cache-control'), 'no-store');
    const [[log]] = await ctx.pool.query(
      "SELECT performed_by, metadata FROM document_activity_logs WHERE document_id = ? AND activity_type = 'signing_session_started'",
      [documentId],
    );
    assert.equal(Number(log.performed_by), asha.id);
    assert.equal((typeof log.metadata === 'string' ? JSON.parse(log.metadata) : log.metadata).via, 'account');
  });

  test('after signing, the status refreshes and the next person is told', async () => {
    ctx.zoho.state.setActionStatus(requestId, 'asha@acme.test', 'SIGNED');
    const refreshed = await me('asha', 'POST', `/${signers[0].id}/refresh`);
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.equal(refreshed.body.data.state, 'signed');
    await waitFor(async () => (await ctx.api('ravi', 'GET', '/api/notifications')).body.data.some((n) => n.type === 'signature_requested'));
    assert.equal((await me('ravi', 'GET')).body.pending, 1);
  });

  test('once complete, every recipient can download the signed copy, and nobody else', async () => {
    ctx.zoho.state.setActionStatus(requestId, 'ravi@acme.test', 'SIGNED');
    ctx.zoho.state.setRequestStatus(requestId, 'completed');
    await sync.syncDocument(documentId, { source: 'test' });
    await waitFor(async () => (await me('ravi', 'GET')).body.data[0].can_download_signed);

    const signed = await ctx.api('ravi', 'GET', `/api/me/signing/${signers[1].id}/signed`);
    assert.equal(signed.status, 200);
    assert.deepEqual(signed.body, SIGNED_PDF);
    assert.equal((await ctx.api('ravi', 'GET', `/api/me/signing/${signers[0].id}/signed`)).status, 404);
    assert.equal((await me('asha', 'POST', `/${signers[0].id}/session`)).status, 409);
    assert.equal((await me('asha', 'GET')).body.data[0].state, 'completed');
  });

  test('switching an account off ends access at once', async () => {
    assert.equal((await ctx.api('admin', 'PATCH', `/api/users/${asha.id}`, { json: { is_active: false } })).status, 200);
    assert.equal((await me('asha', 'GET')).status, 401);
    const reset = await ctx.api('admin', 'PATCH', `/api/users/${ravi.id}`, { json: { role: 'sender', password: 'another-long-password' } });
    assert.equal(reset.body.data.role, 'sender');
  });
});
