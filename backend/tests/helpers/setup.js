/**
 * Integration-test bootstrap: mock Zoho + fresh MySQL database + running app.
 *
 * Requires MySQL. Defaults match docker-compose.yml (127.0.0.1:3307, root/devpassword);
 * override with TEST_DB_HOST / TEST_DB_PORT / TEST_DB_SOCKET / TEST_DB_USER / TEST_DB_PASSWORD.
 * Set SKIP_DB_TESTS=1 to skip integration tests.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { startMockZoho } from './mockZoho.js';

export const WEBHOOK_SECRET = 'test-webhook-secret';
export const PASSWORD = 'correct-horse-battery';

export const SAMPLE_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
);

export async function databaseAvailable() {
  if (process.env.SKIP_DB_TESTS === '1') return false;
  try {
    const conn = await mysql.createConnection(dbSettings());
    await conn.end();
    return true;
  } catch {
    return false;
  }
}

function dbSettings() {
  return {
    socketPath: process.env.TEST_DB_SOCKET || undefined,
    host: process.env.TEST_DB_HOST || '127.0.0.1',
    port: Number(process.env.TEST_DB_PORT || 3307),
    user: process.env.TEST_DB_USER || 'root',
    password: process.env.TEST_DB_PASSWORD ?? 'devpassword',
  };
}

export async function setupIntegration({ dbName, env = {} }) {
  const zoho = await startMockZoho();
  const storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'zoho-esign-test-'));
  const db = dbSettings();

  Object.assign(process.env, {
    NODE_ENV: 'test',
    LOG_LEVEL: process.env.LOG_LEVEL || 'silent',
    DB_SOCKET_PATH: db.socketPath || '',
    DB_HOST: db.host,
    DB_PORT: String(db.port),
    DB_USER: db.user,
    DB_PASSWORD: db.password,
    DB_NAME: dbName,
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
    STORAGE_DIR: storageDir,
    APP_BASE_URL: 'http://localhost:4000',
    FRONTEND_URL: 'http://localhost:5173',
    ZOHO_SIGN_CLIENT_ID: 'test-client',
    ZOHO_SIGN_CLIENT_SECRET: 'test-secret',
    ZOHO_SIGN_REDIRECT_URI: 'http://localhost:4000/api/zoho-sign/callback',
    ZOHO_SIGN_REFRESH_TOKEN: 'valid-refresh',
    ZOHO_SIGN_ACCOUNTS_URL: zoho.url,
    ZOHO_SIGN_API_BASE_URL: `${zoho.url}/api/v1`,
    ZOHO_SIGN_ENVIRONMENT: 'sandbox',
    // India, so Aadhaar eSign can be exercised (hosts are overridden above, so nothing leaves the machine).
    ZOHO_SIGN_DATA_CENTER: 'in',
    ZOHO_SIGN_WEBHOOK_SECRET: WEBHOOK_SECRET,
    ZOHO_SIGN_WEBHOOK_SYNC_DEBOUNCE_MS: '10',
    ZOHO_SIGN_RETRY_BASE_DELAY_MS: '5',
    ZOHO_SIGN_SYNC_ENABLED: 'false',
    ZOHO_SIGN_MANUAL_REFRESH_MIN_SECONDS: '0',
    ZOHO_SIGN_REMIND_COOLDOWN_MINUTES: '60',
    ...env,
  });

  // Fresh database for this test file.
  const admin = await mysql.createConnection(db);
  await admin.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
  await admin.end();

  const { migrateUp } = await import('../../db/migrate.js');
  await migrateUp({ log: () => {} });
  const { upsertUser } = await import('../../db/createUser.js');
  const users = {
    admin: { email: 'admin@test.local', role: 'admin' },
    sender: { email: 'sender@test.local', role: 'sender' },
    sender2: { email: 'sender2@test.local', role: 'sender' },
    viewer: { email: 'viewer@test.local', role: 'viewer' },
  };
  for (const [name, u] of Object.entries(users)) await upsertUser({ ...u, name, password: PASSWORD });

  const { createApp } = await import('../../app.js');
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const sessions = {};
  async function login(name) {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ email: users[name].email, password: PASSWORD }),
    });
    if (res.status !== 200) throw new Error(`login ${name} failed: ${res.status}`);
    sessions[name] = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  }
  for (const name of Object.keys(users)) await login(name);

  /** Authenticated JSON/multipart request as a named user. */
  async function api(name, method, urlPath, { json, form, headers = {}, redirect = 'follow' } = {}) {
    const init = {
      method,
      redirect,
      headers: { 'X-Requested-With': 'XMLHttpRequest', ...(sessions[name] ? { Cookie: sessions[name] } : {}), ...headers },
    };
    if (json !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(json);
    } else if (form) {
      init.body = form;
    }
    const res = await fetch(`${baseUrl}${urlPath}`, init);
    const type = res.headers.get('content-type') || '';
    const body = type.includes('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, body, headers: res.headers };
  }

  async function uploadPdf(name, { documentName = 'Test agreement', buffer = SAMPLE_PDF, filename = 'agreement.pdf' } = {}) {
    const form = new FormData();
    form.append('files', new Blob([buffer], { type: 'application/pdf' }), filename);
    form.append('document_name', documentName);
    form.append('category', 'Contracts');
    return api(name, 'POST', '/api/documents/upload', { form });
  }

  const pool = (await import('../../db/pool.js')).getPool();

  async function teardown() {
    const sync = await import('../../modules/zoho-sign/zohoSign.sync.js');
    sync.stopScheduler();
    await new Promise((resolve) => server.close(resolve));
    await (await import('../../db/pool.js')).closePool();
    await zoho.close();
    await fs.rm(storageDir, { recursive: true, force: true }).catch(() => {});
  }

  return { zoho, baseUrl, api, login, uploadPdf, pool, users, sessions, storageDir, teardown };
}

export function signWebhook(body, secret = WEBHOOK_SECRET) {
  return crypto.createHmac('sha256', secret).update(body).digest('base64');
}

export async function waitFor(predicate, { timeoutMs = 3000, intervalMs = 25 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}
