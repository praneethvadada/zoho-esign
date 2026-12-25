/**
 * End-to-end workflow tests: real app + MySQL + mock Zoho Sign.
 * Run `docker compose up -d mysql` first (see tests/helpers/setup.js).
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { CERTIFICATE_PDF, SIGNED_PDF } from './helpers/mockZoho.js';
import { SAMPLE_PDF, databaseAvailable, setupIntegration, signWebhook, waitFor } from './helpers/setup.js';

const hasDb = await databaseAvailable();

describe('Zoho Sign integration workflow', { skip: hasDb ? false : 'MySQL not reachable (run docker compose up -d mysql)' }, () => {
  let ctx;
  let sync;

  before(async () => {
    ctx = await setupIntegration({ dbName: 'zoho_esign_test' });
    sync = await import('../modules/zoho-sign/zohoSign.sync.js');
  });
  after(async () => ctx && ctx.teardown());

  const signersPayload = {
    is_sequential: true,
    signers: [
      { recipient_name: 'Alice Signer', recipient_email: 'alice@example.com', designation: 'CEO', signing_order: 1, action_type: 'SIGN', verification_type: 'EMAIL' },
      { recipient_name: 'Bob Approver', recipient_email: 'bob@example.com', signing_order: 2, action_type: 'APPROVER', verification_type: 'NONE' },
      { recipient_name: 'Carol Viewer', recipient_email: 'carol@example.com', signing_order: 3, action_type: 'VIEW', verification_type: 'NONE' },
    ],
  };
  const sendSettings = { email_subject: 'Please sign the agreement', email_message: 'Thanks!', email_reminders: true, reminder_period: 3 };

  async function draftReadyToSend(user = 'sender', name = 'Agreement', payload = signersPayload) {
    const up = await ctx.uploadPdf(user, { documentName: name });
    assert.equal(up.status, 201, JSON.stringify(up.body));
    const id = up.body.data[0].id;
    const s = await ctx.api(user, 'PUT', `/api/documents/${id}/signers`, { json: payload });
    assert.equal(s.status, 200, JSON.stringify(s.body));
    const [alice, bob] = s.body.data;
    const f = await ctx.api(user, 'PUT', `/api/documents/${id}/fields`, {
      json: {
        pages: [{ width: 612, height: 792 }],
        fields: [
          { signer_id: alice.id, field_type: 'SIGNATURE', field_position: { page: 0, x: 72, y: 650, width: 150, height: 40 } },
          { signer_id: alice.id, field_type: 'DATE', field_position: { page: 0, x: 250, y: 660, width: 100, height: 20 } },
          { signer_id: bob.id, field_type: 'INITIALS', field_position: { page: 0, x: 400, y: 650, width: 60, height: 30 } },
        ],
      },
    });
    assert.equal(f.status, 200, JSON.stringify(f.body));
    return { id, signers: s.body.data };
  }

  async function sendWebhook(payload, { secret, signature } = {}) {
    const body = JSON.stringify(payload);
    return fetch(`${ctx.baseUrl}/api/webhooks/zoho-sign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-ZS-WEBHOOK-SIGNATURE': signature ?? signWebhook(body, secret) },
      body,
    });
  }

  async function documentRow(id) {
    const [[row]] = await ctx.pool.query('SELECT * FROM documents WHERE id = ?', [id]);
    return row;
  }

  // ------------------------------------------------------------------ auth

  test('login rejects a wrong password and protects API routes', async () => {
    const bad = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ email: 'sender@test.local', password: 'nope' }),
    });
    assert.equal(bad.status, 401);
    const anon = await ctx.api('nobody', 'GET', '/api/documents');
    assert.equal(anon.status, 401);
    const me = await ctx.api('sender', 'GET', '/api/auth/me');
    assert.equal(me.body.data.role, 'sender');
  });

  test('mutating requests without the CSRF header are refused', async () => {
    const res = await fetch(`${ctx.baseUrl}/api/documents/1/remind`, { method: 'POST', headers: { Cookie: ctx.sessions.sender } });
    assert.equal(res.status, 403);
  });

  // --------------------------------------------------------------- uploads

  test('upload accepts real PDFs and rejects spoofed content', async () => {
    const ok = await ctx.uploadPdf('sender');
    assert.equal(ok.status, 201);
    assert.equal(ok.body.data[0].document_status, 'draft');
    assert.equal(ok.body.data[0].category, 'Contracts');

    const spoofed = await ctx.uploadPdf('sender', { buffer: Buffer.from('MZ this is really an executable'), filename: 'evil.pdf' });
    assert.equal(spoofed.status, 400);

    const form = new FormData();
    form.append('files', new Blob([Buffer.from('hello')], { type: 'text/plain' }), 'notes.txt');
    const txt = await ctx.api('sender', 'POST', '/api/documents/upload', { form });
    assert.equal(txt.status, 400);
  });

  test('multiple files create one draft each, with per-file metadata', async () => {
    const form = new FormData();
    form.append('files', new Blob([SAMPLE_PDF], { type: 'application/pdf' }), 'one.pdf');
    form.append('files', new Blob([SAMPLE_PDF], { type: 'application/pdf' }), 'two.pdf');
    form.append('metadata', JSON.stringify([{ document_name: 'First', category: 'HR' }, { document_name: 'Second', description: 'NDA' }]));
    const res = await ctx.api('sender', 'POST', '/api/documents/upload', { form });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body.data.map((d) => d.document_name), ['First', 'Second']);
  });

  test('viewers cannot upload; other senders cannot see the document', async () => {
    const viewerUpload = await ctx.uploadPdf('viewer');
    assert.equal(viewerUpload.status, 403);
    const { body } = await ctx.uploadPdf('sender');
    const id = body.data[0].id;
    assert.equal((await ctx.api('sender2', 'GET', `/api/documents/${id}`)).status, 404);
    assert.equal((await ctx.api('sender2', 'GET', `/api/documents/${id}/original`)).status, 404);
    assert.equal((await ctx.api('viewer', 'GET', `/api/documents/${id}`)).status, 200);
    assert.equal((await ctx.api('viewer', 'PUT', `/api/documents/${id}/signers`, { json: signersPayload })).status, 403);
    const original = await ctx.api('admin', 'GET', `/api/documents/${id}/original`);
    assert.equal(original.status, 200);
    assert.deepEqual(original.body, SAMPLE_PDF);
  });

  // ------------------------------------------------------- signers + fields

  test('signer validation errors are reported per field', async () => {
    const { body } = await ctx.uploadPdf('sender');
    const id = body.data[0].id;
    const bad = await ctx.api('sender', 'PUT', `/api/documents/${id}/signers`, {
      json: { is_sequential: true, signers: [{ recipient_name: '', recipient_email: 'not-an-email', signing_order: 1, action_type: 'SIGN' }] },
    });
    assert.equal(bad.status, 422);
    const paths = bad.body.error.details.map((d) => d.path);
    assert.ok(paths.includes('signers.0.recipient_email'));
    assert.ok(paths.includes('signers.0.recipient_name'));
  });

  test('send is refused until every signer has a signature field', async () => {
    const { body } = await ctx.uploadPdf('sender');
    const id = body.data[0].id;
    await ctx.api('sender', 'PUT', `/api/documents/${id}/signers`, { json: signersPayload });
    const res = await ctx.api('sender', 'POST', `/api/documents/${id}/send-for-signature`, { json: sendSettings });
    assert.equal(res.status, 422);
    const messages = res.body.error.details.map((d) => d.message).join(' | ');
    assert.match(messages, /Alice Signer needs at least one Signature field/);
    assert.match(messages, /Bob Approver \(approver\) needs at least one field/);
  });

  // ------------------------------------------------------------------ send

  let sentId;
  let requestId;

  test('send for signature creates and submits the Zoho request', async () => {
    const { id } = await draftReadyToSend();
    const res = await ctx.api('sender', 'POST', `/api/documents/${id}/send-for-signature`, { json: { ...sendSettings, expiration_date: new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10) } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.document_status, 'awaiting_signature');
    assert.equal(res.body.data.zoho_environment, 'sandbox');
    sentId = id;

    const row = await documentRow(id);
    requestId = row.zoho_request_id;
    assert.ok(requestId);
    const zohoRecord = ctx.zoho.state.requests.get(requestId);
    assert.equal(zohoRecord.request_name, 'Please sign the agreement');
    assert.equal(zohoRecord.notes, 'Thanks!');
    assert.equal(zohoRecord.is_sequential, true);
    assert.equal(zohoRecord.expiration_days, 10);
    assert.equal(zohoRecord.reminder_period, 3);
    assert.equal(zohoRecord.file_name, 'agreement.pdf');

    const create = ctx.zoho.state.lastCall('POST', /^\/api\/v1\/requests$/);
    assert.match(create.headers.authorization, /^Zoho-oauthtoken at-\d+$/);
    const actions = JSON.parse(create.form.get('data')).requests.actions;
    assert.deepEqual(actions.map((a) => [a.recipient_email, a.action_type, a.signing_order, a.verify_recipient]), [
      ['alice@example.com', 'SIGN', 1, true],
      ['bob@example.com', 'APPROVER', 2, false],
      ['carol@example.com', 'VIEW', 3, false],
    ]);
    assert.equal(actions[0].verification_type, 'EMAIL');

    // Fields went to the right action ids (mock returned actions in reverse order).
    const submitted = zohoRecord.submitted.actions;
    const aliceAction = zohoRecord.actions.find((a) => a.recipient_email === 'alice@example.com');
    const aliceSubmit = submitted.find((a) => a.action_id === aliceAction.action_id);
    assert.equal(aliceSubmit.fields.image_fields[0].field_type_name, 'Signature');
    assert.equal(aliceSubmit.fields.image_fields[0].page_no, 0);
    assert.equal(aliceSubmit.fields.image_fields[0].x_coord, 72);
    assert.equal(aliceSubmit.fields.date_fields[0].field_type_name, 'Date');
    const carolSubmit = submitted.find((a) => a.action_type === 'VIEW');
    assert.equal(carolSubmit.fields, undefined);

    const [signers] = await ctx.pool.query('SELECT recipient_email, action_id, action_status FROM document_signers WHERE document_id = ? ORDER BY signing_order', [id]);
    assert.ok(signers.every((s) => s.action_id && s.action_status === 'UNOPENED'));

    const notes = await ctx.api('sender', 'GET', '/api/notifications');
    const types = notes.body.data.map((n) => n.type);
    assert.ok(types.includes('document_sent'));
    assert.ok(types.includes('signing_pending'));
  });

  test('Aadhaar eSign: only signers may require it, and Zoho receives allowed_cloud_provider_ids [25]', async () => {
    const withMethods = (aliceMethod, bobMethod) => ({
      ...signersPayload,
      signers: signersPayload.signers.map((s, i) => ({ ...s, signing_method: [aliceMethod, bobMethod, 'STANDARD'][i] })),
    });

    const { body } = await ctx.uploadPdf('sender');
    const bad = await ctx.api('sender', 'PUT', `/api/documents/${body.data[0].id}/signers`, { json: withMethods('AADHAAR', 'AADHAAR') });
    assert.equal(bad.status, 422);
    assert.ok(bad.body.error.details.some((d) => d.path === 'signers.1.signing_method'));

    const { id, signers } = await draftReadyToSend('sender', 'Aadhaar agreement', withMethods('AADHAAR', 'STANDARD'));
    assert.deepEqual(signers.map((s) => s.signing_method), ['AADHAAR', 'STANDARD', 'STANDARD']);

    const res = await ctx.api('sender', 'POST', `/api/documents/${id}/send-for-signature`, { json: sendSettings });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const create = ctx.zoho.state.lastCall('POST', /^\/api\/v1\/requests$/);
    const actions = JSON.parse(create.form.get('data')).requests.actions;
    const byEmail = Object.fromEntries(actions.map((a) => [a.recipient_email, a]));
    assert.deepEqual(byEmail['alice@example.com'].allowed_cloud_provider_ids, [25]);
    assert.equal(byEmail['alice@example.com'].verification_type, 'EMAIL');
    assert.equal('allowed_cloud_provider_ids' in byEmail['bob@example.com'], false);
    assert.equal('allowed_cloud_provider_ids' in byEmail['carol@example.com'], false);

    const activity = await ctx.api('sender', 'GET', `/api/documents/${id}/activity`);
    const sent = activity.body.data.find((a) => a.activity_type === 'sent');
    assert.match(sent.description, /Aadhaar eSign required for: Alice Signer/);
  });

  test('a sent document cannot be sent again, edited, or deleted', async () => {
    assert.equal((await ctx.api('sender', 'POST', `/api/documents/${sentId}/send-for-signature`, { json: sendSettings })).status, 409);
    assert.equal((await ctx.api('sender', 'PUT', `/api/documents/${sentId}/signers`, { json: signersPayload })).status, 409);
    assert.equal((await ctx.api('sender', 'DELETE', `/api/documents/${sentId}`)).status, 409);
  });

  test('concurrent sends of one draft submit exactly once', async () => {
    const { id } = await draftReadyToSend('sender', 'Race');
    const before = ctx.zoho.state.calls.filter((c) => c.path.endsWith('/submit')).length;
    const results = await Promise.all([1, 2, 3].map(() => ctx.api('sender', 'POST', `/api/documents/${id}/send-for-signature`, { json: sendSettings })));
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 409, 409]);
    const afterCount = ctx.zoho.state.calls.filter((c) => c.path.endsWith('/submit')).length;
    assert.equal(afterCount - before, 1);
  });

  // -------------------------------------------------------------- webhooks

  test('webhooks with a bad signature are rejected', async () => {
    const res = await sendWebhook({ requests: { request_id: requestId }, notifications: { operation_type: 'RequestViewed' } }, { secret: 'wrong' });
    assert.equal(res.status, 401);
    const unsigned = await sendWebhook({ requests: { request_id: requestId } }, { signature: '' });
    assert.equal(unsigned.status, 401);
  });

  test('a signing webhook records the signer and reconciles status', async () => {
    const zohoRecord = ctx.zoho.state.requests.get(requestId);
    const alice = zohoRecord.actions.find((a) => a.recipient_email === 'alice@example.com');
    ctx.zoho.state.setActionStatus(requestId, 'alice@example.com', 'SIGNED');
    const performedAt = Date.now() - 60_000;
    const payload = {
      requests: { request_id: requestId, request_status: 'inprogress' },
      notifications: { operation_type: 'RequestSigningSuccess', action_id: alice.action_id, performed_by_email: 'alice@example.com', performed_at: performedAt },
    };
    const res = await sendWebhook(payload);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).status, 'received');

    const dup = await sendWebhook(payload);
    assert.equal((await dup.json()).status, 'duplicate');

    await waitFor(async () => (await documentRow(sentId)).document_status === 'partially_signed');
    await sync.waitForIdle();
    const [[signer]] = await ctx.pool.query("SELECT * FROM document_signers WHERE document_id = ? AND recipient_email = 'alice@example.com'", [sentId]);
    assert.equal(signer.action_status, 'SIGNED');
    // signed_at comes from the webhook's performed_at (MySQL DATETIME rounds to the second).
    assert.ok(Math.abs(new Date(signer.signed_at).getTime() - performedAt) <= 1000);

    const [activity] = await ctx.pool.query("SELECT activity_type FROM document_activity_logs WHERE document_id = ? AND activity_type = 'recipient_signed'", [sentId]);
    assert.equal(activity.length, 1, 'signature logged exactly once (webhook + sync)');
  });

  test('completion downloads and stores the signed PDF and certificate', async () => {
    ctx.zoho.state.setActionStatus(requestId, 'bob@example.com', 'SIGNED');
    ctx.zoho.state.setActionStatus(requestId, 'carol@example.com', 'VIEWED');
    ctx.zoho.state.setRequestStatus(requestId, 'completed');
    const res = await sendWebhook({ requests: { request_id: requestId, request_status: 'completed' }, notifications: { operation_type: 'RequestCompleted' } });
    assert.equal(res.status, 200);

    await waitFor(async () => (await documentRow(sentId)).certificate_file_path);
    await sync.waitForIdle();
    const row = await documentRow(sentId);
    assert.equal(row.document_status, 'completed');
    assert.ok(row.completed_at);
    assert.notEqual(row.signed_file_path, row.original_file_path);

    const signed = await ctx.api('sender', 'GET', `/api/documents/${sentId}/signed`);
    assert.equal(signed.status, 200);
    assert.deepEqual(signed.body, SIGNED_PDF);
    assert.match(signed.headers.get('content-disposition'), /attachment; filename="Agreement - signed.pdf"/);
    const cert = await ctx.api('sender', 'GET', `/api/documents/${sentId}/certificate`);
    assert.deepEqual(cert.body, CERTIFICATE_PDF);
    const original = await ctx.api('sender', 'GET', `/api/documents/${sentId}/original`);
    assert.deepEqual(original.body, SAMPLE_PDF, 'original is kept unchanged');

    assert.equal((await ctx.api('sender2', 'GET', `/api/documents/${sentId}/signed`)).status, 404);
    assert.equal((await ctx.api('sender', 'DELETE', `/api/documents/${sentId}`)).status, 409);

    const [[approver]] = await ctx.pool.query("SELECT action_status FROM document_signers WHERE document_id = ? AND recipient_email = 'bob@example.com'", [sentId]);
    assert.equal(approver.action_status, 'APPROVED');
    const notes = await ctx.api('sender', 'GET', '/api/notifications');
    assert.ok(notes.body.data.some((n) => n.type === 'document_completed'));
  });

  test('a late out-of-order webhook does not regress a completed document', async () => {
    const alice = ctx.zoho.state.requests.get(requestId).actions.find((a) => a.recipient_email === 'alice@example.com');
    await sendWebhook({ requests: { request_id: requestId }, notifications: { operation_type: 'RequestViewed', action_id: alice.action_id, performed_at: Date.now() } });
    await new Promise((r) => setTimeout(r, 100));
    await sync.waitForIdle();
    assert.equal((await documentRow(sentId)).document_status, 'completed');
    const [[signer]] = await ctx.pool.query("SELECT action_status FROM document_signers WHERE document_id = ? AND recipient_email = 'alice@example.com'", [sentId]);
    assert.equal(signer.action_status, 'SIGNED');
  });

  // ------------------------------------------------- decline / expire / recall

  test('a decline found by manual refresh records the reason and notifies', async () => {
    const { id } = await draftReadyToSend('sender', 'To be declined');
    await ctx.api('sender', 'POST', `/api/documents/${id}/send-for-signature`, { json: sendSettings });
    const rid = (await documentRow(id)).zoho_request_id;
    const alice = ctx.zoho.state.requests.get(rid).actions.find((a) => a.recipient_email === 'alice@example.com');

    await sendWebhook({
      requests: { request_id: rid },
      notifications: { operation_type: 'RequestRejected', action_id: alice.action_id, reason: 'Wrong amount', performed_at: Date.now() },
    });
    ctx.zoho.state.setActionStatus(rid, 'alice@example.com', 'DECLINED');
    ctx.zoho.state.setRequestStatus(rid, 'declined');
    await waitFor(async () => (await documentRow(id)).document_status === 'declined');
    await sync.waitForIdle();

    const status = await ctx.api('sender', 'GET', `/api/documents/${id}/signing-status`);
    const aliceRow = status.body.data.signers.find((s) => s.recipient_email === 'alice@example.com');
    assert.equal(aliceRow.action_status, 'DECLINED');
    assert.equal(aliceRow.decline_reason, 'Wrong amount');
    const notes = await ctx.api('sender', 'GET', '/api/notifications');
    const declined = notes.body.data.find((n) => n.type === 'document_declined' && n.document_id === id);
    assert.match(declined.message, /Wrong amount/);
  });

  test('the fallback scheduler picks up an expiry without any webhook', async () => {
    const { id } = await draftReadyToSend('sender', 'To expire');
    await ctx.api('sender', 'POST', `/api/documents/${id}/send-for-signature`, { json: sendSettings });
    const rid = (await documentRow(id)).zoho_request_id;
    ctx.zoho.state.setRequestStatus(rid, 'expired');
    await ctx.pool.query('UPDATE documents SET next_sync_at = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE id = ?', [id]);
    const summary = await sync.runSyncCycle();
    assert.ok(summary.synced >= 1);
    assert.equal((await documentRow(id)).document_status, 'expired');
  });

  test('recall cancels signing at Zoho; remind honours the cooldown', async () => {
    const { id } = await draftReadyToSend('sender', 'To recall');
    await ctx.api('sender', 'POST', `/api/documents/${id}/send-for-signature`, { json: sendSettings });

    const r1 = await ctx.api('sender', 'POST', `/api/documents/${id}/remind`);
    assert.equal(r1.status, 200);
    const r2 = await ctx.api('sender', 'POST', `/api/documents/${id}/remind`);
    assert.equal(r2.status, 429);

    assert.equal((await ctx.api('sender2', 'POST', `/api/documents/${id}/recall`, { json: {} })).status, 404);
    const recall = await ctx.api('sender', 'POST', `/api/documents/${id}/recall`, { json: { reason: 'Terms changed' } });
    assert.equal(recall.status, 200);
    assert.equal(recall.body.data.document_status, 'recalled');
    assert.ok(ctx.zoho.state.lastCall('POST', new RegExp(`/requests/${(await documentRow(id)).zoho_request_id}/recall$`)));
    assert.equal((await ctx.api('sender', 'DELETE', `/api/documents/${id}`)).status, 204);
    assert.equal((await ctx.api('sender', 'GET', `/api/documents/${id}`)).status, 404);
  });

  // ------------------------------------------------- failures and retries

  test('an expired access token is refreshed transparently on 401', async () => {
    const { id } = await draftReadyToSend('sender', 'Token refresh');
    await ctx.api('sender', 'POST', `/api/documents/${id}/send-for-signature`, { json: sendSettings });
    const tokenCallsBefore = ctx.zoho.state.tokenRequests();
    ctx.zoho.state.invalidateTokens();
    const res = await ctx.api('sender', 'GET', `/api/documents/${id}/signing-status?refresh=true`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.refreshed, true);
    assert.equal(ctx.zoho.state.tokenRequests(), tokenCallsBefore + 1);
  });

  test('transient 503s on reads are retried with backoff', async () => {
    const id = sentId; // completed document: refresh still allowed
    ctx.zoho.state.failNext('GET', /^\/api\/v1\/requests\/\d+$/, 503, 2);
    const res = await ctx.api('sender', 'GET', `/api/documents/${id}/signing-status?refresh=true`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.refreshed, true);
  });

  test('a failed submit marks the document failed; a retry discards the stale Zoho draft', async () => {
    const { id } = await draftReadyToSend('sender', 'Submit fails');
    ctx.zoho.state.failNext('POST', /\/submit$/, 400, 1, { code: 9056, status: 'failure', message: 'Field coordinates are out of bounds' });
    const first = await ctx.api('sender', 'POST', `/api/documents/${id}/send-for-signature`, { json: sendSettings });
    assert.equal(first.status, 502);
    assert.match(first.body.error.message, /out of bounds/);
    const failed = await documentRow(id);
    assert.equal(failed.document_status, 'failed');
    assert.match(failed.last_error, /out of bounds/);
    const staleRequestId = failed.zoho_request_id;

    const retry = await ctx.api('sender', 'POST', `/api/documents/${id}/send-for-signature`, { json: sendSettings });
    assert.equal(retry.status, 200);
    assert.equal(ctx.zoho.state.requests.get(staleRequestId).deleted, true);
    assert.notEqual((await documentRow(id)).zoho_request_id, staleRequestId);
  });

  test('a create that never reaches Zoho is not retried (no duplicate envelopes)', async () => {
    const { id } = await draftReadyToSend('sender', 'Create 503');
    const before = ctx.zoho.state.calls.filter((c) => c.method === 'POST' && c.path === '/api/v1/requests').length;
    ctx.zoho.state.failNext('POST', /^\/api\/v1\/requests$/, 503, 1);
    const res = await ctx.api('sender', 'POST', `/api/documents/${id}/send-for-signature`, { json: sendSettings });
    assert.equal(res.status, 502);
    const afterCount = ctx.zoho.state.calls.filter((c) => c.method === 'POST' && c.path === '/api/v1/requests').length;
    assert.equal(afterCount - before, 1);
    assert.equal((await documentRow(id)).document_status, 'failed');
  });

  // -------------------------------------------------------------- dashboard

  test('stats and listing support filters, search, sorting and pagination', async () => {
    const stats = await ctx.api('sender', 'GET', '/api/documents/stats');
    assert.equal(stats.status, 200);
    const s = stats.body.data;
    assert.ok(s.total >= s.draft + s.completed + s.declined + s.expired);
    assert.ok(s.completed >= 1 && s.declined >= 1 && s.expired >= 1);
    assert.equal(s.sent_for_signature, s.total - s.draft);

    const completed = await ctx.api('sender', 'GET', '/api/documents?status=completed');
    assert.ok(completed.body.data.every((d) => d.document_status === 'completed'));
    const search = await ctx.api('sender', 'GET', '/api/documents?search=alice%40example.com');
    assert.ok(search.body.data.length >= 1);
    const paged = await ctx.api('sender', 'GET', '/api/documents?pageSize=2&page=2&sort=document_name&order=asc');
    assert.equal(paged.body.data.length, 2);
    assert.equal(paged.body.pagination.page, 2);
    const badSort = await ctx.api('sender', 'GET', '/api/documents?sort=password_hash');
    assert.equal(badSort.status, 422);

    const otherStats = await ctx.api('sender2', 'GET', '/api/documents/stats');
    assert.equal(otherStats.body.data.total, 0, 'senders only count their own documents');
  });

  test('activity timeline records the full audit trail', async () => {
    const res = await ctx.api('sender', 'GET', `/api/documents/${sentId}/activity`);
    const types = res.body.data.map((a) => a.activity_type);
    for (const t of ['uploaded', 'signers_updated', 'fields_updated', 'sent', 'recipient_signed', 'status_completed', 'signed_document_stored', 'certificate_stored', 'downloaded_signed']) {
      assert.ok(types.includes(t), `missing ${t}`);
    }
  });

  // ------------------------------------------------------------ OAuth flow

  test('OAuth connect: state is checked, untrusted accounts servers are refused, the token is stored encrypted', async () => {
    assert.equal((await ctx.api('sender', 'GET', '/api/zoho-sign/connect?format=json')).status, 403);

    const start = await ctx.api('admin', 'GET', '/api/zoho-sign/connect?format=json');
    assert.equal(start.status, 200);
    const authUrl = new URL(start.body.url);
    assert.equal(authUrl.pathname, '/oauth/v2/auth');
    assert.equal(authUrl.searchParams.get('access_type'), 'offline');
    const state = authUrl.searchParams.get('state');
    const stateCookie = start.headers.getSetCookie().find((c) => c.startsWith('zs_oauth_state=')).split(';')[0];
    const withState = { Cookie: `${ctx.sessions.admin}; ${stateCookie}` };

    const forged = await ctx.api('admin', 'GET', `/api/zoho-sign/callback?code=good-code&state=forged`, { headers: withState, redirect: 'manual' });
    assert.match(forged.headers.get('location'), /error=invalid_state/);

    const evil = await ctx.api('admin', 'GET', `/api/zoho-sign/callback?code=good-code&state=${state}&accounts-server=${encodeURIComponent('https://accounts.evil.example')}`, { headers: withState, redirect: 'manual' });
    assert.match(evil.headers.get('location'), /error=untrusted_accounts_server/);

    const ok = await ctx.api('admin', 'GET', `/api/zoho-sign/callback?code=good-code&state=${state}`, { headers: withState, redirect: 'manual' });
    assert.equal(ok.status, 302);
    assert.match(ok.headers.get('location'), /\/settings\/zoho\?connected=1$/);

    const [[conn]] = await ctx.pool.query("SELECT * FROM zoho_sign_connections WHERE connection_status = 'connected'");
    assert.ok(conn);
    assert.ok(!conn.encrypted_refresh_token.includes('valid-refresh'));

    const status = await ctx.api('admin', 'GET', '/api/zoho-sign/connection-status?verify=true');
    assert.equal(status.body.data.connected, true);
    assert.equal(status.body.data.source, 'database');
    assert.equal(status.body.data.verified, true);
    assert.equal(status.body.data.is_test_mode, true);

    const senderView = await ctx.api('sender', 'GET', '/api/zoho-sign/connection-status');
    assert.equal(senderView.body.data.api_base_url, undefined, 'non-admins do not see connection internals');
  });
});
