import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { before, describe, test } from 'node:test';

process.env.NODE_ENV = 'test';
process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
process.env.ZOHO_SIGN_WEBHOOK_SECRET = 'unit-secret';

let cryptoSvc, webhook, constants, validation, fileType, docService, zohoConfig, permissions, zohoService, links;

before(async () => {
  cryptoSvc = await import('../services/crypto.service.js');
  webhook = await import('../modules/zoho-sign/zohoSign.webhook.js');
  constants = await import('../modules/zoho-sign/zohoSign.constants.js');
  validation = await import('../modules/zoho-sign/zohoSign.validation.js');
  fileType = await import('../utils/fileType.js');
  docService = await import('../modules/documents/documents.service.js');
  zohoConfig = await import('../config/zohoSign.config.js');
  permissions = await import('../config/permissions.js');
  zohoService = await import('../modules/zoho-sign/zohoSign.service.js');
  links = await import('../modules/signing/signingLinks.service.js');
});

describe('crypto.service', () => {
  test('encrypt/decrypt round-trips and uses a fresh IV each time', () => {
    const a = cryptoSvc.encrypt('1000.refresh.token');
    const b = cryptoSvc.encrypt('1000.refresh.token');
    assert.notEqual(a, b);
    assert.ok(!a.includes('refresh'));
    assert.equal(cryptoSvc.decrypt(a), '1000.refresh.token');
  });

  test('decrypt rejects tampered ciphertext (GCM auth tag)', () => {
    const parts = cryptoSvc.encrypt('secret').split(':');
    const ct = Buffer.from(parts[3], 'base64');
    ct[0] ^= 0xff;
    parts[3] = ct.toString('base64');
    assert.throws(() => cryptoSvc.decrypt(parts.join(':')));
  });

  test('password hashing verifies only the right password', async () => {
    const hash = await cryptoSvc.hashPassword('a-long-password');
    assert.equal(await cryptoSvc.verifyPassword('a-long-password', hash), true);
    assert.equal(await cryptoSvc.verifyPassword('wrong-password', hash), false);
    assert.equal(await cryptoSvc.verifyPassword('x', 'garbage'), false);
  });
});

describe('webhook signature verification', () => {
  const body = Buffer.from('{"requests":{"request_id":"1"},"notifications":{"operation_type":"RequestCompleted"}}');

  test('accepts base64(HMAC-SHA256(key=secret, msg=raw body))', () => {
    const signature = crypto.createHmac('sha256', 'unit-secret').update(body).digest('base64');
    assert.deepEqual(webhook.verifyWebhookSignature({ rawBody: body, signature }), { ok: true });
  });

  test("reproduces Zoho's published HMAC example", () => {
    // Worked example from Zoho's "Securing Zoho Sign Webhooks with HMAC authentication" help page,
    // payload copied literally (including its doubled opening brace).
    const zohoPayload = '{{"requests":{"request_name":"Test Name"},"notifications":{"operation_type":"RequestSigningSuccess"}}';
    const zohoSecret = 'thisisthesamplekeyfortestingpurposes';
    const zohoSignature = 'drbSrM4H816RYKpZiRBLddUa0yHaTrwjtY04sIZFZus=';
    assert.equal(webhook.computeSignature(zohoPayload, zohoSecret), zohoSignature);
    assert.deepEqual(
      webhook.verifyWebhookSignature({ rawBody: Buffer.from(zohoPayload), signature: zohoSignature, secret: zohoSecret }),
      { ok: true },
    );
  });

  test('rejects a wrong, missing or hex-encoded signature', () => {
    const hex = crypto.createHmac('sha256', 'unit-secret').update(body).digest('hex');
    assert.equal(webhook.verifyWebhookSignature({ rawBody: body, signature: hex }).ok, false);
    assert.equal(webhook.verifyWebhookSignature({ rawBody: body, signature: undefined }).reason, 'missing_signature');
    const other = crypto.createHmac('sha256', 'other').update(body).digest('base64');
    assert.equal(webhook.verifyWebhookSignature({ rawBody: body, signature: other }).reason, 'bad_signature');
  });

  test('rejects a body modified after signing (e.g. re-serialised JSON)', () => {
    const signature = crypto.createHmac('sha256', 'unit-secret').update(body).digest('base64');
    const reserialised = Buffer.from(JSON.stringify(JSON.parse(body.toString()), null, 2));
    assert.equal(webhook.verifyWebhookSignature({ rawBody: reserialised, signature }).ok, false);
  });

  test('without a configured secret, webhooks are rejected', () => {
    const r = webhook.verifyWebhookSignature({ rawBody: body, signature: 'x', secret: '' });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'secret_not_configured');
  });

  test('parseWebhookPayload tolerates missing optional keys', () => {
    const e = webhook.parseWebhookPayload({ requests: { request_id: 123 }, notifications: { operation_type: 'RequestViewed', performed_at: 1555062604837, action_id: 9 } });
    assert.equal(e.requestId, '123');
    assert.equal(e.actionId, '9');
    assert.equal(e.performedAt.toISOString(), new Date(1555062604837).toISOString());
    assert.equal(webhook.parseWebhookPayload({}).requestId, null);
  });
});

describe('status mapping', () => {
  const signers = (statuses) => statuses.map((s, i) => ({ id: i + 1, action_type: 'SIGN', action_status: s }));

  test('in-progress requests map to awaiting or partially signed', () => {
    assert.equal(constants.mapRequestStatus('inprogress', signers(['UNOPENED', 'VIEWED'])), 'awaiting_signature');
    assert.equal(constants.mapRequestStatus('inprogress', signers(['SIGNED', 'UNOPENED'])), 'partially_signed');
  });

  test('terminal Zoho statuses, including both spellings of declined', () => {
    assert.equal(constants.mapRequestStatus('completed', []), 'completed');
    assert.equal(constants.mapRequestStatus('declined', []), 'declined');
    assert.equal(constants.mapRequestStatus('rejected', []), 'declined');
    assert.equal(constants.mapRequestStatus('expired', []), 'expired');
    assert.equal(constants.mapRequestStatus('recalled', []), 'recalled');
  });

  test('unknown or draft statuses carry no change', () => {
    assert.equal(constants.mapRequestStatus('draft', []), null);
    assert.equal(constants.mapRequestStatus('something_new', []), null);
  });

  test('viewers do not count towards "partially signed"', () => {
    const list = [
      { action_type: 'VIEW', action_status: 'VIEWED' },
      { action_type: 'SIGN', action_status: 'UNOPENED' },
    ];
    assert.equal(constants.mapRequestStatus('inprogress', list), 'awaiting_signature');
  });

  test('action statuses normalise; approvers become APPROVED', () => {
    assert.equal(constants.normaliseActionStatus('SIGNED', 'SIGN'), 'SIGNED');
    assert.equal(constants.normaliseActionStatus('SIGNED', 'APPROVER'), 'APPROVED');
    assert.equal(constants.normaliseActionStatus('NOACTION', 'SIGN'), 'UNOPENED');
    assert.equal(constants.normaliseActionStatus('rejected', 'SIGN'), 'DECLINED');
    assert.equal(constants.normaliseActionStatus('WEIRD', 'SIGN'), null);
  });
});

describe('field mapping', () => {
  const field = (type, page = 0) => ({ field_type: type, required: true, field_position: { page, x: 72.4, y: 100.6, width: 150, height: 40 } });

  test('grouped format puts each type in its documented group', () => {
    const grouped = constants.buildActionFields([field('SIGNATURE'), field('DATE'), field('CHECKBOX'), field('FULL_NAME')], { documentId: 'd1', actionId: 'a1', offset: 0 });
    assert.deepEqual(Object.keys(grouped).sort(), ['check_boxes', 'date_fields', 'image_fields', 'text_fields']);
    const sig = grouped.image_fields[0];
    assert.equal(sig.field_type_name, 'Signature');
    assert.equal(sig.document_id, 'd1');
    assert.equal(sig.action_id, 'a1');
    assert.equal(sig.page_no, 0);
    assert.equal(sig.x_coord, 72);
    assert.equal(sig.y_coord, 101);
    assert.equal(sig.abs_width, 150);
    assert.equal(sig.is_mandatory, true);
    assert.equal(grouped.text_fields[0].name_format, 'FULL_NAME');
  });

  test('field names are unique across actions via the offset', () => {
    const a = constants.buildActionFields([field('SIGNATURE')], { documentId: 'd', actionId: 'a1', offset: 0 });
    const b = constants.buildActionFields([field('SIGNATURE')], { documentId: 'd', actionId: 'a2', offset: 1 });
    assert.notEqual(a.image_fields[0].field_name, b.image_fields[0].field_name);
  });
});

describe('validateReadyToSend', () => {
  const doc = { original_file_path: 'x', page_meta: { pages: [{ width: 612, height: 792 }] } };
  const signer = (id, action_type = 'SIGN', extra = {}) => ({ id, recipient_name: `S${id}`, action_type, verification_type: 'EMAIL', ...extra });
  const sig = (signer_id, pos = {}) => ({ signer_id, field_type: 'SIGNATURE', field_position: { page: 0, x: 10, y: 10, width: 100, height: 30, ...pos } });

  test('a complete draft passes', () => {
    assert.deepEqual(validation.validateReadyToSend({ document: doc, signers: [signer(1)], fields: [sig(1)], settings: {} }), []);
  });

  test('every signer needs a signature field; viewers may not have fields', () => {
    const problems = validation.validateReadyToSend({
      document: doc,
      signers: [signer(1), signer(2, 'VIEW')],
      fields: [sig(2)],
      settings: {},
    });
    const messages = problems.map((p) => p.message).join(' | ');
    assert.match(messages, /S1 needs at least one Signature field/);
    assert.match(messages, /S2 only views/);
  });

  test('fields must fit on an existing page', () => {
    const problems = validation.validateReadyToSend({
      document: doc,
      signers: [signer(1)],
      fields: [sig(1), sig(1, { page: 3 }), sig(1, { x: 600 })],
      settings: {},
    });
    assert.equal(problems.length, 2);
  });

  test('OFFLINE verification without a code is rejected', () => {
    const problems = validation.validateReadyToSend({ document: doc, signers: [signer(1, 'SIGN', { verification_type: 'OFFLINE' })], fields: [sig(1)], settings: {} });
    assert.match(problems[0].message, /verification code/);
  });

  test('expiration must be in the future', () => {
    const problems = validation.validateReadyToSend({ document: doc, signers: [signer(1)], fields: [sig(1)], settings: { expiration_date: '2000-01-01' } });
    assert.match(problems[0].message, /after today/);
  });

  test('expirationDaysFromDate counts whole days', () => {
    assert.equal(validation.expirationDaysFromDate('2026-12-31', new Date('2026-12-24T18:00:00Z')), 7);
  });

  test('signer payload schema rejects duplicates and all-viewer lists', () => {
    const dup = validation.signersPayloadSchema.safeParse({
      is_sequential: true,
      signers: [
        { recipient_name: 'A', recipient_email: 'a@x.com', signing_order: 1, action_type: 'SIGN' },
        { recipient_name: 'B', recipient_email: 'A@x.com', signing_order: 2, action_type: 'SIGN' },
      ],
    });
    assert.equal(dup.success, false);
    const viewers = validation.signersPayloadSchema.safeParse({ signers: [{ recipient_name: 'A', recipient_email: 'a@x.com', signing_order: 1, action_type: 'VIEW' }] });
    assert.equal(viewers.success, false);
  });

  test('SMS verification requires phone and country code', () => {
    const r = validation.signerSchema.safeParse({ recipient_name: 'A', recipient_email: 'a@x.com', signing_order: 1, action_type: 'SIGN', verification_type: 'SMS' });
    assert.equal(r.success, false);
  });
});

describe('Aadhaar eSign', () => {
  const doc = { original_file_path: 'x', page_meta: { pages: [{ width: 612, height: 792 }] } };
  const sig = (signer_id) => ({ signer_id, field_type: 'SIGNATURE', field_position: { page: 0, x: 10, y: 10, width: 100, height: 30 } });
  const row = (id, action_type, signing_method) => ({
    id,
    recipient_name: `S${id}`,
    recipient_email: `s${id}@x.com`,
    signing_order: id,
    action_type,
    verification_type: 'EMAIL',
    signing_method,
  });

  test('an Aadhaar signer is sent with allowed_cloud_provider_ids [25]; others get no provider key', () => {
    const actions = zohoService.buildActions(
      [row(1, 'SIGN', 'AADHAAR'), row(2, 'SIGN', 'STANDARD'), row(3, 'APPROVER', 'AADHAAR'), row(4, 'VIEW', 'STANDARD')],
      { isSequential: true },
    );
    assert.deepEqual(actions[0].allowed_cloud_provider_ids, [25]);
    assert.equal(actions[0].verification_type, 'EMAIL');
    for (const a of actions.slice(1)) assert.equal('allowed_cloud_provider_ids' in a, false);
  });

  test('the schema allows Aadhaar only for signers; the stored method follows required/default settings', () => {
    const base = { recipient_name: 'A', recipient_email: 'a@x.com', signing_order: 1 };
    assert.equal(validation.signerSchema.parse({ ...base, action_type: 'SIGN' }).signing_method, undefined);
    const resolve = docService.resolveSigningMethod;
    const sign = (signing_method) => ({ action_type: 'SIGN', signing_method });
    assert.equal(resolve(sign(undefined), { requireAadhaar: false, aadhaarDefault: false }), 'STANDARD');
    assert.equal(resolve(sign(undefined), { requireAadhaar: false, aadhaarDefault: true }), 'AADHAAR');
    assert.equal(resolve(sign('STANDARD'), { requireAadhaar: false, aadhaarDefault: true }), 'STANDARD', 'the sender can opt out per signer');
    assert.equal(resolve(sign('STANDARD'), { requireAadhaar: true, aadhaarDefault: false }), 'AADHAAR', 'required overrides the sender');
    assert.equal(resolve({ action_type: 'APPROVER', signing_method: undefined }, { requireAadhaar: true, aadhaarDefault: true }), 'STANDARD');
    assert.equal(validation.signerSchema.safeParse({ ...base, action_type: 'SIGN', signing_method: 'AADHAAR' }).success, true);
    const approver = validation.signerSchema.safeParse({ ...base, action_type: 'APPROVER', signing_method: 'AADHAAR' });
    assert.equal(approver.success, false);
    assert.match(approver.error.issues[0].message, /only to recipients who sign/);
  });

  test('sending with an Aadhaar signer needs the India data centre', () => {
    const input = { document: doc, signers: [row(1, 'SIGN', 'AADHAAR')], fields: [sig(1)], settings: {} };
    assert.deepEqual(validation.validateReadyToSend({ ...input, dataCenter: 'in' }), []);
    const problems = validation.validateReadyToSend({ ...input, dataCenter: 'com' });
    assert.match(problems[0].message, /India data centre.*United States/);
  });

  test('when Aadhaar is required, every signer (not approvers or viewers) must use it', () => {
    const problems = validation.validateReadyToSend({
      document: doc,
      signers: [row(1, 'SIGN', 'AADHAAR'), row(2, 'SIGN', 'STANDARD'), row(3, 'APPROVER', 'STANDARD'), row(4, 'VIEW', 'STANDARD')],
      fields: [sig(1), sig(2), { ...sig(3), field_type: 'INITIALS' }],
      settings: {},
      dataCenter: 'in',
      requireAadhaar: true,
    });
    assert.deepEqual(problems.map((p) => p.message), ['S2: Aadhaar eSign is required for every signer']);
  });
});

describe('signing on this website (embedded)', () => {
  const doc = (extra = {}) => ({ id: 1, document_status: 'awaiting_signature', is_sequential: 1, ...extra });
  const s = (id, order, action_type = 'SIGN', extra = {}) => ({ id, signing_order: order, action_type, action_status: 'UNOPENED', is_embedded: action_type === 'SIGN' ? 1 : 0, ...extra });

  test('only signers are marked is_embedded, and only when embedded signing is on', () => {
    const signers = [
      { ...s(1, 1), recipient_name: 'A', recipient_email: 'a@x.com', verification_type: 'NONE' },
      { ...s(2, 2, 'APPROVER'), recipient_name: 'B', recipient_email: 'b@x.com', verification_type: 'NONE' },
      { ...s(3, 3, 'VIEW'), recipient_name: 'C', recipient_email: 'c@x.com', verification_type: 'NONE' },
    ];
    const on = zohoService.buildActions(signers, { isSequential: true, embedded: true });
    assert.deepEqual(on.map((a) => a.is_embedded), [true, undefined, undefined]);
    const off = zohoService.buildActions(signers, { isSequential: true });
    assert.ok(off.every((a) => !('is_embedded' in a)));
  });

  test('sequential: only the lowest open order may sign; approvers block, viewers do not', () => {
    const signers = [s(1, 1, 'VIEW'), s(2, 2), s(3, 3, 'APPROVER'), s(4, 4)];
    assert.equal(links.signerState(doc(), signers, signers[1]), 'ready');
    assert.equal(links.signerState(doc(), signers, signers[3]), 'waiting');
    assert.equal(links.isSignersTurn(doc(), signers, signers[1]), true);
    assert.equal(links.isSignersTurn(doc(), signers, signers[3]), false);
    signers[1].action_status = 'SIGNED';
    assert.equal(links.signerState(doc({ document_status: 'partially_signed' }), signers, signers[1]), 'signed');
    assert.equal(links.isSignersTurn(doc(), signers, signers[3]), false, 'the approver (order 3) is still pending');
    signers[2].action_status = 'APPROVED';
    assert.equal(links.isSignersTurn(doc(), signers, signers[3]), true);
  });

  test('parallel: every open signer may sign at once; finished documents are never ready', () => {
    const signers = [s(1, 1), s(2, 1)];
    const parallel = doc({ is_sequential: 0 });
    assert.deepEqual(signers.map((x) => links.signerState(parallel, signers, x)), ['ready', 'ready']);
    for (const status of ['completed', 'declined', 'expired', 'recalled']) {
      assert.equal(links.signerState(doc({ document_status: status }), signers, signers[0]), status);
    }
    assert.equal(links.signerState(doc({ document_status: 'draft' }), signers, signers[0]), 'unavailable');
    assert.equal(links.signerState(doc(), [{ ...signers[0], action_status: 'DECLINED' }], { ...signers[0], action_status: 'DECLINED' }), 'declined');
  });

  test('tokens are 43-char base64url, stored only as hash + ciphertext; links use the URL fragment', () => {
    const { token, tokenHash, tokenEncrypted } = links.newSigningToken();
    assert.match(token, links.SIGNING_TOKEN_PATTERN);
    assert.equal(tokenHash, links.hashSigningToken(token));
    assert.ok(!tokenEncrypted.includes(token));
    assert.equal(cryptoSvc.decrypt(tokenEncrypted), token);
    assert.match(links.signingLinkFor(token), new RegExp(`/sign#${token}$`));
    const pages = links.redirectPages();
    assert.deepEqual(Object.keys(pages), ['sign_success', 'sign_completed', 'sign_declined', 'sign_later']);
    assert.match(pages.sign_declined, /\/sign\/complete\?result=declined$/);
  });

  test('My documents: recipients who act through the provider\'s email show as by_email', () => {
    const doc = { document_status: 'awaiting_signature', is_sequential: 0 };
    const signers = [s(1, 1), s(2, 1, 'APPROVER'), { ...s(3, 1), is_embedded: 0 }, s(4, 1, 'SIGN', { action_status: 'SIGNED' })];
    assert.deepEqual(signers.map((x) => links.recipientState(doc, signers, x)), ['ready', 'by_email', 'by_email', 'signed']);
    assert.equal(links.recipientState({ ...doc, document_status: 'completed' }, signers, signers[1]), 'completed');
    assert.match(links.myDocumentsLink(42), /\/my-documents\?open=42$/);
  });

  test('the email check only applies when someone signs on this website', async () => {
    assert.deepEqual(await links.embeddedSigningProblems({ enabled: false, signers: [s(1, 1)] }), []);
    assert.deepEqual(await links.embeddedSigningProblems({ enabled: true, signers: [s(1, 1, 'VIEW')] }), []);
  });
});

describe('verification default', () => {
  test('none when signing on this website, an email code otherwise; an explicit choice always wins', () => {
    assert.equal(docService.resolveVerificationType({}, { embeddedSigning: true }), 'NONE');
    assert.equal(docService.resolveVerificationType({}, { embeddedSigning: false }), 'EMAIL');
    assert.equal(docService.resolveVerificationType({ verification_type: 'SMS' }, { embeddedSigning: true }), 'SMS');
  });
});

describe('signing order normalisation', () => {
  test('sequential orders are renumbered 1..n preserving intent', () => {
    const out = docService.normaliseSigningOrder(
      [
        { recipient_name: 'C', signing_order: 5 },
        { recipient_name: 'A', signing_order: 1 },
        { recipient_name: 'B', signing_order: 3 },
      ],
      true,
    );
    assert.deepEqual(out.map((s) => [s.recipient_name, s.signing_order]), [['A', 1], ['B', 2], ['C', 3]]);
  });

  test('parallel signing puts everyone at order 1', () => {
    const out = docService.normaliseSigningOrder([{ signing_order: 2 }, { signing_order: 7 }], false);
    assert.deepEqual(out.map((s) => s.signing_order), [1, 1]);
  });
});

describe('file type sniffing', () => {
  test('detects PDF, DOCX and DOC by content', () => {
    assert.equal(fileType.sniffFileType(Buffer.from('%PDF-1.7\n...')), 'pdf');
    const docx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('....word/document.xml....')]);
    assert.equal(fileType.sniffFileType(docx), 'docx');
    const doc = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
    assert.equal(fileType.sniffFileType(doc), 'doc');
  });

  test('rejects lookalikes', () => {
    assert.equal(fileType.sniffFileType(Buffer.from('MZ\x90\x00 this is an exe')), null);
    const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('not a word file')]);
    assert.equal(fileType.sniffFileType(zip), null);
  });

  test('detects encrypted PDFs and sanitises names', () => {
    assert.equal(fileType.isEncryptedPdf(Buffer.from('%PDF-1.4 trailer <</Encrypt 5 0 R>>')), true);
    assert.equal(fileType.isEncryptedPdf(Buffer.from('%PDF-1.4 plain')), false);
    assert.equal(fileType.sanitizeFileName('../../etc/pass"wd.pdf'), 'passwd.pdf');
    assert.equal(fileType.sanitizeFileName('C:\\Users\\me\\contract.pdf'), 'contract.pdf');
  });
});

describe('Zoho data centres', () => {
  test('API and accounts hosts per data centre, including sandbox', () => {
    assert.equal(zohoConfig.signApiBaseFor('com', 'production'), 'https://sign.zoho.com/api/v1');
    assert.equal(zohoConfig.signApiBaseFor('in', 'sandbox'), 'https://signsandbox.zoho.in/api/v1');
    assert.equal(zohoConfig.accountsUrlFor('eu'), 'https://accounts.zoho.eu');
    assert.equal(zohoConfig.accountsUrlFor('ca'), 'https://accounts.zohocloud.ca');
    assert.equal(zohoConfig.dataCenterFromAccountsUrl('https://accounts.zoho.com.au'), 'com.au');
    assert.equal(zohoConfig.dataCenterFromAccountsUrl('https://accounts.evil.example'), null);
  });
});

describe('permissions', () => {
  const doc = { created_by: 1 };
  test('senders reach only their own documents; viewers read everything but change nothing', () => {
    assert.equal(permissions.canAccessDocument({ id: 1, role: 'sender' }, doc, 'send'), true);
    assert.equal(permissions.canAccessDocument({ id: 2, role: 'sender' }, doc, 'read'), false);
    assert.equal(permissions.canAccessDocument({ id: 2, role: 'viewer' }, doc, 'read'), true);
    assert.equal(permissions.canAccessDocument({ id: 2, role: 'viewer' }, doc, 'write'), false);
    assert.equal(permissions.canAccessDocument({ id: 9, role: 'admin' }, doc, 'delete'), true);
    assert.equal(permissions.hasPermission({ role: 'sender' }, 'zoho:manage'), false);
  });
});
