import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateZohoSignConfig, zohoSignConfig } from './zohoSign.config.js';

const env = process.env;
const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function int(value, fallback) {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
}

function bool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

const nodeEnv = env.NODE_ENV || 'development';
const isProd = nodeEnv === 'production';
const port = int(env.PORT, 4000);
const appBaseUrl = (env.APP_BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '');

export const config = Object.freeze({
  nodeEnv,
  isProd,
  isTest: nodeEnv === 'test',
  port,
  // Loopback by default: on a server, only the reverse proxy should reach the app.
  host: env.HOST || '127.0.0.1',
  /** Public URL of this backend (used for the OAuth redirect and email links). */
  appBaseUrl,
  /** Name shown to signers on the signing pages and in emails sent to them. */
  appName: (env.APP_NAME || 'TRIVON PEOPLE').trim(),
  /** Where the browser UI lives. Same as appBaseUrl when the backend serves the built frontend. */
  frontendUrl: (env.FRONTEND_URL || appBaseUrl).replace(/\/+$/, ''),
  /** Comma-separated origins allowed to call the API with credentials (dev only; prod is same-origin). */
  corsOrigins: (env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  trustProxy: env.TRUST_PROXY || (isProd ? '1' : 'false'),
  db: {
    // Same-host MySQL: prefer the Unix socket. MySQL 8's default caching_sha2_password
    // refuses a plain-TCP login after a server restart (no TLS, no cached hash).
    socketPath: env.DB_SOCKET_PATH || '',
    host: env.DB_HOST || '127.0.0.1',
    port: int(env.DB_PORT, 3306),
    user: env.DB_USER || 'root',
    password: env.DB_PASSWORD || '',
    database: env.DB_NAME || 'zoho_esign',
    connectionLimit: int(env.DB_CONNECTION_LIMIT, 10),
  },
  auth: {
    jwtSecret: env.JWT_SECRET || '',
    sessionTtlHours: int(env.SESSION_TTL_HOURS, 8),
    cookieName: 'zs_session',
    cookieSecure: bool(env.COOKIE_SECURE, isProd),
  },
  /** 32-byte key (base64 or hex) used for AES-256-GCM encryption of secrets at rest. */
  encryptionKey: env.ENCRYPTION_KEY || '',
  uploads: {
    maxFileSizeMb: int(env.MAX_UPLOAD_MB, 20),
    maxFiles: int(env.MAX_UPLOAD_FILES, 10),
  },
  storageDir: path.resolve(backendRoot, env.STORAGE_DIR || 'storage'),
  frontendDist: path.resolve(backendRoot, env.FRONTEND_DIST || '../frontend/dist'),
  smtp: {
    host: env.SMTP_HOST || '',
    port: int(env.SMTP_PORT, 587),
    secure: bool(env.SMTP_SECURE, false),
    user: env.SMTP_USER || '',
    password: env.SMTP_PASSWORD || '',
    from: env.MAIL_FROM_EMAIL ? `${(env.MAIL_FROM_NAME || env.APP_NAME || 'TRIVON PEOPLE').replace(/[<>"]/g, '')} <${env.MAIL_FROM_EMAIL}>` : env.SMTP_FROM || 'TRIVON PEOPLE <no-reply@localhost>',
  },
  /** How often dated changes, reminders and email retries run. */
  hrJobsIntervalSeconds: Math.max(30, int(env.HR_JOBS_INTERVAL_SECONDS, 300)),
  logLevel: env.LOG_LEVEL || (nodeEnv === 'test' ? 'silent' : 'info'),
  zohoSign: zohoSignConfig,
});

/** Throws with every problem at once so misconfiguration is obvious at startup. */
export function assertConfig() {
  const problems = [...validateZohoSignConfig()];
  if (config.auth.jwtSecret.length < 32) problems.push('JWT_SECRET must be at least 32 characters');
  if (!config.encryptionKey) problems.push('ENCRYPTION_KEY is required (32 random bytes, base64 or hex)');
  if (config.isProd && !config.zohoSign.webhookSecret) {
    problems.push('ZOHO_SIGN_WEBHOOK_SECRET is required in production (webhook HMAC verification)');
  }
  if (config.isProd && !config.auth.cookieSecure) problems.push('COOKIE_SECURE must be true in production');
  if (problems.length) {
    const err = new Error(`Invalid configuration:\n - ${problems.join('\n - ')}`);
    err.code = 'CONFIG_INVALID';
    throw err;
  }
}
