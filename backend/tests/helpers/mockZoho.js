/**
 * In-process mock of Zoho Accounts + Zoho Sign, shaped after the documented
 * request/response formats. Used by integration tests so the real HTTP
 * client, retries and token handling are exercised end to end.
 */
import http from 'node:http';

export const SIGNED_PDF = Buffer.from('%PDF-1.4\n% signed copy from mock Zoho\n%%EOF\n');
export const CERTIFICATE_PDF = Buffer.from('%PDF-1.4\n% completion certificate from mock Zoho\n%%EOF\n');

export async function startMockZoho() {
  let tokenCounter = 0;
  let idCounter = 1000;
  const validTokens = new Set();
  const requests = new Map();
  const calls = [];
  const failures = []; // { match: (method, path) => bool, status, body, times }

  const state = {
    calls,
    requests,
    refreshToken: 'valid-refresh',
    authCode: 'good-code',
    invalidateTokens: () => validTokens.clear(),
    tokenRequests: () => calls.filter((c) => c.path === '/oauth/v2/token').length,
    failNext(method, pathRegex, status, times = 1, body) {
      failures.push({ match: (m, p) => m === method && pathRegex.test(p), status, times, body });
    },
    setActionStatus(requestId, email, status) {
      const r = requests.get(String(requestId));
      const a = r.actions.find((x) => x.recipient_email === email);
      a.action_status = status;
    },
    setRequestStatus(requestId, status) {
      requests.get(String(requestId)).request_status = status;
    },
    lastCall(method, pathRegex) {
      return [...calls].reverse().find((c) => c.method === method && pathRegex.test(c.path));
    },
  };

  function send(res, status, body, headers = {}) {
    const isBuffer = Buffer.isBuffer(body);
    res.writeHead(status, { 'Content-Type': isBuffer ? 'application/pdf' : 'application/json', ...headers });
    res.end(isBuffer ? body : JSON.stringify(body));
  }

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const contentType = req.headers['content-type'] || '';
    let form = null;
    if (contentType.startsWith('multipart/form-data')) {
      form = await new Response(raw, { headers: { 'content-type': contentType } }).formData();
    } else if (contentType.startsWith('application/x-www-form-urlencoded')) {
      form = new URLSearchParams(raw.toString());
    }
    const call = { method: req.method, path, query: url.searchParams, headers: req.headers, form, raw };
    calls.push(call);

    const failure = failures.find((f) => f.times > 0 && f.match(req.method, path));
    if (failure) {
      failure.times--;
      return send(res, failure.status, failure.body ?? { code: 9999, status: 'failure', message: `Injected ${failure.status}` });
    }

    // ---- Zoho Accounts -------------------------------------------------
    if (path === '/oauth/v2/token' && req.method === 'POST') {
      const grant = form.get('grant_type');
      if (form.get('client_id') !== 'test-client' || form.get('client_secret') !== 'test-secret') {
        return send(res, 200, { error: 'invalid_client' });
      }
      if (grant === 'refresh_token' && form.get('refresh_token') === state.refreshToken) {
        const token = `at-${++tokenCounter}`;
        validTokens.add(token);
        return send(res, 200, { access_token: token, api_domain: 'https://www.zohoapis.com', token_type: 'Bearer', expires_in: 3600 });
      }
      if (grant === 'authorization_code' && form.get('code') === state.authCode) {
        const token = `at-${++tokenCounter}`;
        validTokens.add(token);
        return send(res, 200, { access_token: token, refresh_token: state.refreshToken, expires_in: 3600 });
      }
      return send(res, 200, { error: 'invalid_code' });
    }
    if (path === '/oauth/v2/token/revoke') return send(res, 200, { status: 'success' });

    // ---- Zoho Sign -----------------------------------------------------
    if (!path.startsWith('/api/v1/')) return send(res, 404, { message: 'not found' });
    const auth = req.headers.authorization || '';
    const token = auth.replace(/^Zoho-oauthtoken /, '');
    if (!auth.startsWith('Zoho-oauthtoken ') || !validTokens.has(token)) {
      return send(res, 401, { code: 9041, status: 'failure', message: 'Invalid Oauth Token' });
    }

    if (path === '/api/v1/fieldtypes') {
      return send(res, 200, { code: 0, status: 'success', field_types: [{ field_type_name: 'Signature', field_category: 'image' }] });
    }

    if (path === '/api/v1/requests' && req.method === 'POST') {
      const data = JSON.parse(form.get('data')).requests;
      const file = form.get('file');
      if (!file || !(await file.arrayBuffer()).byteLength) return send(res, 400, { code: 4001, status: 'failure', message: 'File is required' });
      const requestId = String(++idCounter);
      const record = {
        request_id: requestId,
        request_name: data.request_name,
        request_status: 'draft',
        is_sequential: data.is_sequential,
        expiration_days: data.expiration_days,
        email_reminders: data.email_reminders,
        reminder_period: data.reminder_period,
        notes: data.notes,
        redirect_pages: data.redirect_pages,
        document_ids: [{ document_id: String(++idCounter), document_name: file.name, total_pages: 1 }],
        // Deliberately reversed: the client must not rely on array order.
        actions: [...data.actions].reverse().map((a) => ({ ...a, action_id: String(++idCounter), action_status: 'NOACTION' })),
        submitted: null,
        file_name: file.name,
      };
      requests.set(requestId, record);
      return send(res, 200, { code: 0, status: 'success', message: 'Document has been added', requests: structuredClone(record) });
    }

    // Embedded signing: one-time signing URL for an action marked is_embedded.
    const embed = path.match(/^\/api\/v1\/requests\/(\d+)\/actions\/(\d+)\/embedtoken$/);
    if (embed && req.method === 'POST') {
      const record = requests.get(embed[1]);
      const action = record?.actions.find((a) => a.action_id === embed[2]);
      if (!action) return send(res, 404, { code: 4004, status: 'failure', message: 'Action does not exist' });
      if (!action.is_embedded) return send(res, 400, { code: 4021, status: 'failure', message: 'Recipient is not an embedded signer' });
      if (record.request_status !== 'inprogress') return send(res, 400, { code: 4022, status: 'failure', message: 'Document is not in progress' });
      return send(res, 200, { code: 0, status: 'success', sign_url: `https://sign.mock.test/embedded/${embed[2]}?t=${++idCounter}` });
    }

    const m = path.match(/^\/api\/v1\/requests\/(\d+)(?:\/(\w+))?$/);
    if (m) {
      const record = requests.get(m[1]);
      if (!record) return send(res, 404, { code: 4004, status: 'failure', message: 'Document does not exist' });
      const sub = m[2];
      if (!sub && req.method === 'GET') {
        return send(res, 200, { code: 0, status: 'success', requests: { ...structuredClone(record), expire_by: Date.now() + 86_400_000 } });
      }
      if (sub === 'submit' && req.method === 'POST') {
        record.submitted = JSON.parse(form.get('data')).requests;
        record.request_status = 'inprogress';
        record.actions.forEach((a) => {
          a.action_status = 'UNOPENED';
        });
        return send(res, 200, { code: 0, status: 'success', requests: { request_id: record.request_id, request_status: 'inprogress', actions: structuredClone(record.actions) } });
      }
      if (sub === 'remind' && req.method === 'POST') return send(res, 200, { code: 0, status: 'success', message: 'Reminder sent' });
      if (sub === 'recall' && req.method === 'POST') {
        record.request_status = 'recalled';
        return send(res, 200, { code: 0, status: 'success', message: 'Document recalled' });
      }
      if (sub === 'delete' && req.method === 'PUT') {
        record.deleted = true;
        return send(res, 200, { code: 0, status: 'success', message: 'Document moved to trash' });
      }
      if (sub === 'pdf' && req.method === 'GET') {
        if (record.request_status !== 'completed') return send(res, 400, { code: 4010, status: 'failure', message: 'Document not completed' });
        return send(res, 200, SIGNED_PDF);
      }
      if (sub === 'completioncertificate' && req.method === 'GET') {
        if (record.request_status !== 'completed') return send(res, 400, { code: 4010, status: 'failure', message: 'Document not completed' });
        return send(res, 200, CERTIFICATE_PDF);
      }
    }
    return send(res, 404, { code: 404, status: 'failure', message: `Mock has no route for ${req.method} ${path}` });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
