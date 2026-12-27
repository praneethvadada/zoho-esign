/**
 * Signing on this website (Zoho embedded signing), end to end:
 * real app + MySQL + mock Zoho + mock SMTP.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startMockSmtp } from './helpers/mockSmtp.js';
import { databaseAvailable, setupIntegration, waitFor } from './helpers/setup.js';

const hasDb = await databaseAvailable();
const FRONTEND = 'https://sign.acme.test';

describe('signing on this website', { skip: hasDb ? false : 'MySQL not reachable (run docker compose up -d mysql)' }, () => {
  let ctx;
  let smtp;
  let links;
  let sync;
  let documentId;
  let requestId;
  let aliceToken;
  let bobToken;
  let signers;

  before(async () => {
    smtp = await startMockSmtp();
    ctx = await setupIntegration({
      dbName: 'zoho_esign_test_embedded',
      env: {
        ZOHO_SIGN_EMBEDDED_SIGNING: 'true',
        ZOHO_SIGN_AADHAAR_DEFAULT: 'true',
        FRONTEND_URL: FRONTEND,
        APP_NAME: 'Acme Sign',
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: String(smtp.port),
        SMTP_SECURE: 'false',
        SMTP_USER: '',
        SMTP_FROM: 'Acme Sign <sign@acme.test>',
      },
    });
    links = await import('../modules/signing/signingLinks.service.js');
    sync = await import('../modules/zoho-sign/zohoSign.sync.js');
  });
  after(async () => {
    if (ctx) await ctx.teardown();
    if (smtp) await smtp.close();
  });

  /** Signer-side request: no session cookie. */
  const pub = (path, json) => ctx.api('anonymous', 'POST', `/api/public/signing/${path}`, { json });
  const tokenFrom = (message) => message.text.match(/\/sign#([A-Za-z0-9_-]{43})/)?.[1];

  test('signers default to Aadhaar eSign but the sender can opt a signer out', async () => {
    const up = await ctx.uploadPdf('sender', { documentName: 'Supply agreement' });
    documentId = up.body.data[0].id;
    const res = await ctx.api('sender', 'PUT', `/api/documents/${documentId}/signers`, {
      json: {
        is_sequential: true,
        signers: [
          { recipient_name: 'Alice Signer', recipient_email: 'alice@example.com', signing_order: 1, action_type: 'SIGN', verification_type: 'NONE', private_notes: 'Initial page 2 please' },
          { recipient_name: 'Bob Signer', recipient_email: 'bob@example.com', signing_order: 2, action_type: 'SIGN', verification_type: 'NONE', signing_method: 'STANDARD' },
          { recipient_name: 'Carol Viewer', recipient_email: 'carol@example.com', signing_order: 3, action_type: 'VIEW', verification_type: 'NONE' },
        ],
      },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    signers = res.body.data;
    assert.deepEqual(signers.map((s) => s.signing_method), ['AADHAAR', 'STANDARD', 'STANDARD']);
    const f = await ctx.api('sender', 'PUT', `/api/documents/${documentId}/fields`, {
      json: {
        pages: [{ width: 612, height: 792 }],
        fields: [
          { signer_id: signers[0].id, field_type: 'SIGNATURE', field_position: { page: 0, x: 72, y: 650, width: 150, height: 40 } },
          { signer_id: signers[1].id, field_type: 'SIGNATURE', field_position: { page: 0, x: 300, y: 650, width: 150, height: 40 } },
        ],
      },
    });
    assert.equal(f.status, 200, JSON.stringify(f.body));
  });

  test('send marks signers as embedded, sets redirect pages, and emails only the first signer', async () => {
    const res = await ctx.api('sender', 'POST', `/api/documents/${documentId}/send-for-signature`, {
      json: { email_subject: 'Please sign the supply agreement', email_message: 'Thanks, team.', email_reminders: true, reminder_period: 1 },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.signing_mode, 'embedded');

    const create = ctx.zoho.state.lastCall('POST', /^\/api\/v1\/requests$/);
    const data = JSON.parse(create.form.get('data')).requests;
    const byEmail = Object.fromEntries(data.actions.map((a) => [a.recipient_email, a]));
    assert.equal(byEmail['alice@example.com'].is_embedded, true);
    assert.equal(byEmail['bob@example.com'].is_embedded, true);
    assert.equal('is_embedded' in byEmail['carol@example.com'], false, 'Zoho embeds only SIGN recipients');
    assert.deepEqual(byEmail['alice@example.com'].allowed_cloud_provider_ids, [25]);
    assert.equal('allowed_cloud_provider_ids' in byEmail['bob@example.com'], false);
    assert.deepEqual(data.redirect_pages, {
      sign_success: `${FRONTEND}/sign/complete?result=signed`,
      sign_completed: `${FRONTEND}/sign/complete?result=completed`,
      sign_declined: `${FRONTEND}/sign/complete?result=declined`,
      sign_later: `${FRONTEND}/sign/complete?result=later`,
    });
    const [[row]] = await ctx.pool.query('SELECT zoho_request_id FROM documents WHERE id = ?', [documentId]);
    requestId = row.zoho_request_id;

    const [alice] = await waitFor(() => (smtp.to('alice@example.com').length ? smtp.to('alice@example.com') : null));
    assert.equal(smtp.to('bob@example.com').length, 0, 'Bob is second in a sequential order');
    assert.equal(smtp.to('carol@example.com').length, 0);
    assert.equal(alice.subject, 'Please sign the supply agreement');
    assert.match(alice.text, /^From: Acme Sign <sign@acme\.test>/m);
    assert.match(alice.text, /^Reply-To: sender@test\.local/m);
    assert.match(alice.text, /Thanks, team\./);
    assert.match(alice.text, /Note for you: Initial page 2 please/);
    assert.match(alice.text, /Aadhaar eSign/);
    assert.doesNotMatch(alice.text, /zoho/i, 'signer emails never mention the provider');
    aliceToken = tokenFrom(alice);
    assert.ok(aliceToken, 'email carries a /sign#<token> link');
    assert.ok(alice.text.includes(`${FRONTEND}/sign#${aliceToken}`));
  });

  test('the browser never receives token material', async () => {
    const res = await ctx.api('sender', 'GET', `/api/documents/${documentId}`);
    const json = JSON.stringify(res.body);
    assert.doesNotMatch(json, /signing_token/);
    assert.ok(!json.includes(aliceToken));
    const alice = res.body.data.signers.find((s) => s.recipient_email === 'alice@example.com');
    assert.equal(alice.is_embedded, true);
    assert.equal(alice.has_signing_link, true);
    assert.ok(alice.invited_at);
  });

  test('a signer opens their link: lookup, then a one-time signing URL for this site', async () => {
    const look = await pub('lookup', { token: aliceToken });
    assert.equal(look.status, 200, JSON.stringify(look.body));
    assert.deepEqual(look.body.data, {
      app_name: 'Acme Sign',
      document_name: 'Supply agreement',
      sender_name: 'sender',
      recipient_name: 'Alice Signer',
      signing_method: 'aadhaar',
      expires_at: look.body.data.expires_at,
      state: 'ready',
    });
    assert.doesNotMatch(JSON.stringify(look.body), /zoho/i);

    const session = await pub('session', { token: aliceToken });
    assert.equal(session.status, 200, JSON.stringify(session.body));
    assert.match(session.body.data.sign_url, /^https:\/\/sign\.mock\.test\/embedded\//);
    assert.equal(session.headers.get('cache-control'), 'no-store');
    const call = ctx.zoho.state.lastCall('POST', /\/embedtoken$/);
    assert.equal(call.query.get('host'), FRONTEND);
    assert.equal(call.form?.get('host') ?? null, null, 'Zoho rejects host sent in both the query and the body');

    const [[s]] = await ctx.pool.query('SELECT link_opened_at FROM document_signers WHERE id = ?', [signers[0].id]);
    assert.ok(s.link_opened_at);
  });

  test('bad links reveal nothing; the second signer must wait their turn', async () => {
    assert.equal((await pub('lookup', { token: 'A'.repeat(43) })).status, 404);
    assert.equal((await pub('lookup', { token: 'short' })).status, 422);
    assert.equal((await pub('session', {})).status, 422);

    // Only the sender (or an admin) may reveal a signer's link.
    assert.equal((await ctx.api('viewer', 'POST', `/api/documents/${documentId}/signers/${signers[1].id}/signing-link`)).status, 403);
    assert.equal((await ctx.api('sender2', 'POST', `/api/documents/${documentId}/signers/${signers[1].id}/signing-link`)).status, 404);
    const reveal = await ctx.api('sender', 'POST', `/api/documents/${documentId}/signers/${signers[1].id}/signing-link`);
    assert.equal(reveal.status, 200, JSON.stringify(reveal.body));
    bobToken = reveal.body.data.url.split('#')[1];

    assert.equal((await pub('lookup', { token: bobToken })).body.data.state, 'waiting');
    const early = await pub('session', { token: bobToken });
    assert.equal(early.status, 409);
    assert.equal(early.body.error.code, 'NOT_READY');
    assert.equal((await ctx.api('sender', 'POST', `/api/documents/${documentId}/signers/${signers[1].id}/resend-link`)).status, 409);
  });

  test('after the first signer signs, returning to the page refreshes status and emails the next signer', async () => {
    ctx.zoho.state.setActionStatus(requestId, 'alice@example.com', 'SIGNED');
    const look = await pub('lookup', { token: aliceToken, refresh: true });
    assert.equal(look.body.data.state, 'signed');
    const [bob] = await waitFor(() => (smtp.to('bob@example.com').length ? smtp.to('bob@example.com') : null));
    assert.equal(tokenFrom(bob), bobToken, 'the same personal link is used for every email');
    assert.doesNotMatch(bob.text, /Aadhaar/, 'Bob was opted out of Aadhaar');
    assert.equal((await pub('lookup', { token: bobToken })).body.data.state, 'ready');
    assert.equal((await ctx.api('sender', 'POST', `/api/documents/${documentId}/signers/${signers[0].id}/resend-link`)).status, 409, 'Alice already signed');
  });

  test('reminders: manual resend, "Send reminder", and the automatic schedule all email the link', async () => {
    const resend = await ctx.api('sender', 'POST', `/api/documents/${documentId}/signers/${signers[1].id}/resend-link`);
    assert.equal(resend.status, 200, JSON.stringify(resend.body));
    assert.equal(smtp.to('bob@example.com').length, 2);
    assert.match(smtp.to('bob@example.com')[1].subject, /^Reminder: /);

    const zohoRemindsBefore = ctx.zoho.state.calls.filter((c) => c.path.endsWith('/remind')).length;
    const remind = await ctx.api('sender', 'POST', `/api/documents/${documentId}/remind`);
    assert.equal(remind.status, 200, JSON.stringify(remind.body));
    assert.equal(smtp.to('bob@example.com').length, 3);
    assert.equal(ctx.zoho.state.calls.filter((c) => c.path.endsWith('/remind')).length, zohoRemindsBefore, 'nobody left for Zoho to email');

    await ctx.pool.query('UPDATE document_signers SET last_invited_at = NOW() - INTERVAL 2 DAY WHERE id = ?', [signers[1].id]);
    assert.equal(await links.sendDueReminders(), 1);
    assert.equal(smtp.to('bob@example.com').length, 4);
    assert.equal(await links.sendDueReminders(), 0, 'not due again until the next period');
  });

  test('once complete, links show the outcome and can no longer start signing', async () => {
    ctx.zoho.state.setActionStatus(requestId, 'bob@example.com', 'SIGNED');
    ctx.zoho.state.setRequestStatus(requestId, 'completed');
    await sync.syncDocument(documentId, { source: 'test' });
    assert.equal((await pub('lookup', { token: bobToken })).body.data.state, 'completed');
    assert.equal((await pub('session', { token: bobToken })).status, 409);
    assert.equal((await ctx.api('sender', 'POST', `/api/documents/${documentId}/signers/${signers[1].id}/signing-link`)).status, 409);

    const activity = await ctx.api('sender', 'GET', `/api/documents/${documentId}/activity`);
    const types = activity.body.data.map((a) => a.activity_type);
    for (const t of ['sent', 'signer_invited', 'signing_session_started', 'signing_link_copied', 'signer_invite_resent', 'signer_reminded', 'reminded', 'status_completed']) {
      assert.ok(types.includes(t), `missing ${t}`);
    }
    assert.equal(types.filter((t) => t === 'signer_invited').length, 2, 'each signer is invited exactly once');
  });

  test('a signer with an account here is asked to log in: no personal link in their email', async () => {
    const add = await ctx.api('admin', 'POST', '/api/users', {
      json: { name: 'Dana Staff', email: 'dana@example.com', role: 'employee', password: 'dana-long-password' },
    });
    assert.equal(add.status, 201, JSON.stringify(add.body));
    const up = await ctx.uploadPdf('sender', { documentName: 'Leave policy' });
    const id = up.body.data[0].id;
    const [dana] = (
      await ctx.api('sender', 'PUT', `/api/documents/${id}/signers`, {
        json: { signers: [{ recipient_name: 'Dana Staff', recipient_email: 'dana@example.com', signing_order: 1, action_type: 'SIGN' }] },
      })
    ).body.data;
    await ctx.api('sender', 'PUT', `/api/documents/${id}/fields`, {
      json: { pages: [{ width: 612, height: 792 }], fields: [{ signer_id: dana.id, field_type: 'SIGNATURE', field_position: { page: 0, x: 72, y: 650, width: 150, height: 40 } }] },
    });
    const sent = await ctx.api('sender', 'POST', `/api/documents/${id}/send-for-signature`, { json: { email_subject: 'Please read and sign', email_reminders: false } });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));

    const [mail] = await waitFor(() => (smtp.to('dana@example.com').length ? smtp.to('dana@example.com') : null));
    assert.ok(mail.text.includes(`${FRONTEND}/my-documents?open=${dana.id}`));
    assert.match(mail.text, /Log in to Acme Sign and open My documents/);
    assert.equal(tokenFrom(mail), undefined, 'no link that works without logging in');
    assert.doesNotMatch(mail.text, /zoho/i);
    const [[log]] = await ctx.pool.query("SELECT description FROM document_activity_logs WHERE document_id = ? AND activity_type = 'signer_invited'", [id]);
    assert.match(log.description, /in their account and by email$/);
  });

  test('the signing frame is allowed by the content security policy', async () => {
    const res = await fetch(`${ctx.baseUrl}/api/health`);
    assert.match(res.headers.get('content-security-policy'), /frame-src 'self' https:/);
  });
});
