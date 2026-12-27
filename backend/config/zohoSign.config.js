/**
 * Zoho Sign configuration.
 *
 * Data centres follow https://www.zoho.com/sign/api/api-endpoint.html: the Sign
 * API, Accounts (OAuth) server and API console all live on the same domain
 * suffix. The sandbox uses a separate "signsandbox" host on the same suffix
 * (https://help.zoho.com/portal/en/kb/zoho-sign/admin-guide/developer-settings/articles/sandbox-in-zoho-sign).
 *
 * Every endpoint can be overridden through environment variables, so nothing
 * account-specific is hard-coded.
 */

const env = process.env;

export const DATA_CENTERS = Object.freeze({
  com: { label: 'United States', domain: 'zoho.com' },
  eu: { label: 'Europe', domain: 'zoho.eu' },
  in: { label: 'India', domain: 'zoho.in' },
  'com.au': { label: 'Australia', domain: 'zoho.com.au' },
  jp: { label: 'Japan', domain: 'zoho.jp' },
  ca: { label: 'Canada', domain: 'zohocloud.ca' },
  sa: { label: 'Saudi Arabia', domain: 'zoho.sa' },
  uk: { label: 'United Kingdom', domain: 'zoho.uk' },
  sg: { label: 'Singapore', domain: 'zoho.sg' },
  ae: { label: 'United Arab Emirates', domain: 'zoho.ae' },
});

export const ENVIRONMENTS = Object.freeze(['sandbox', 'production']);

/**
 * Zoho offers Aadhaar eSign only to accounts in the India data centre
 * (https://help.zoho.com/portal/en/kb/zoho-sign/general/articles/aadhaar-esign).
 */
export const AADHAAR_DATA_CENTER = 'in';

function int(value, fallback) {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
}

function bool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function stripTrailingSlash(url) {
  return url ? url.replace(/\/+$/, '') : url;
}

export function accountsUrlFor(dataCenter) {
  const dc = DATA_CENTERS[dataCenter];
  if (!dc) throw new Error(`Unknown Zoho data centre "${dataCenter}"`);
  return `https://accounts.${dc.domain}`;
}

export function signApiBaseFor(dataCenter, environment) {
  const dc = DATA_CENTERS[dataCenter];
  if (!dc) throw new Error(`Unknown Zoho data centre "${dataCenter}"`);
  const host = environment === 'sandbox' ? 'signsandbox' : 'sign';
  return `https://${host}.${dc.domain}/api/v1`;
}

/** Map an accounts-server URL returned by Zoho's OAuth redirect back to a data centre key. */
export function dataCenterFromAccountsUrl(accountsUrl) {
  let host;
  try {
    host = new URL(accountsUrl).host.toLowerCase();
  } catch {
    return null;
  }
  for (const [key, dc] of Object.entries(DATA_CENTERS)) {
    if (host === `accounts.${dc.domain}`) return key;
  }
  return null;
}

const dataCenter = (env.ZOHO_SIGN_DATA_CENTER || 'com').toLowerCase();
const environment = (env.ZOHO_SIGN_ENVIRONMENT || 'sandbox').toLowerCase();

export const zohoSignConfig = Object.freeze({
  clientId: env.ZOHO_SIGN_CLIENT_ID || '',
  clientSecret: env.ZOHO_SIGN_CLIENT_SECRET || '',
  redirectUri: env.ZOHO_SIGN_REDIRECT_URI || '',
  /** Optional: a refresh token generated out of band (Self Client). The OAuth connect flow stores one in the DB instead. */
  refreshToken: env.ZOHO_SIGN_REFRESH_TOKEN || '',
  dataCenter,
  environment,
  scopes: env.ZOHO_SIGN_SCOPES || 'ZohoSign.documents.ALL',
  /** Overrides, e.g. for a proxy or a data centre not in the table. */
  accountsUrlOverride: stripTrailingSlash(env.ZOHO_SIGN_ACCOUNTS_URL || ''),
  apiBaseUrlOverride: stripTrailingSlash(env.ZOHO_SIGN_API_BASE_URL || ''),

  webhookSecret: env.ZOHO_SIGN_WEBHOOK_SECRET || '',
  /** Only honoured outside production: lets local testing accept unsigned webhooks. */
  webhookAllowUnsigned: bool(env.ZOHO_SIGN_WEBHOOK_ALLOW_UNSIGNED, false),
  /** If >0 and Zoho sends X-ZS-WEBHOOK-TIMESTAMP, reject events older than this. */
  webhookMaxAgeSeconds: int(env.ZOHO_SIGN_WEBHOOK_MAX_AGE_SECONDS, 0),

  syncEnabled: bool(env.ZOHO_SIGN_SYNC_ENABLED, true),
  syncIntervalSeconds: int(env.ZOHO_SIGN_SYNC_INTERVAL_SECONDS, 300),
  syncBatchSize: int(env.ZOHO_SIGN_SYNC_BATCH_SIZE, 20),
  /** Minimum gap between on-demand refreshes of the same document (UI "Refresh status"). */
  manualRefreshMinSeconds: int(env.ZOHO_SIGN_MANUAL_REFRESH_MIN_SECONDS, 30),
  webhookSyncDebounceMs: int(env.ZOHO_SIGN_WEBHOOK_SYNC_DEBOUNCE_MS, 3000),

  httpTimeoutMs: int(env.ZOHO_SIGN_HTTP_TIMEOUT_MS, 30000),
  maxRetries: int(env.ZOHO_SIGN_MAX_RETRIES, 3),
  retryBaseDelayMs: int(env.ZOHO_SIGN_RETRY_BASE_DELAY_MS, 500),

  /** "grouped" (reference docs) or "flat" (some code samples). See docs/IMPLEMENTATION_PLAN.md. */
  fieldsFormat: (env.ZOHO_SIGN_FIELDS_FORMAT || 'grouped').toLowerCase(),
  remindCooldownMinutes: int(env.ZOHO_SIGN_REMIND_COOLDOWN_MINUTES, 60),
  /** Every "Needs to sign" recipient must use Aadhaar eSign (India data centre only). */
  requireAadhaar: bool(env.ZOHO_SIGN_REQUIRE_AADHAAR, false),
  /** New signers start with Aadhaar eSign selected; the sender can still change it per signer. */
  aadhaarDefault: bool(env.ZOHO_SIGN_AADHAAR_DEFAULT, false),
  /**
   * Signers sign on this website (Zoho embedded signing): Zoho does not email
   * them; this app emails each signer a personal link instead (needs SMTP).
   * https://www.zoho.com/sign/api/embedded-signing.html
   */
  embeddedSigning: bool(env.ZOHO_SIGN_EMBEDDED_SIGNING, false),
  maxFileFetchAttempts: int(env.ZOHO_SIGN_MAX_FILE_FETCH_ATTEMPTS, 10),
});

export function defaultAccountsUrl() {
  return zohoSignConfig.accountsUrlOverride || accountsUrlFor(zohoSignConfig.dataCenter);
}

/**
 * API base for a data centre, honouring the explicit override. Pass a document's own
 * environment, so sandbox documents keep working after switching to production.
 */
export function apiBaseUrl(dataCenter = zohoSignConfig.dataCenter, environment = zohoSignConfig.environment) {
  return zohoSignConfig.apiBaseUrlOverride || signApiBaseFor(dataCenter, environment);
}

/** Hosts we are willing to send the client secret to during the OAuth code exchange. */
export function allowedAccountsHosts() {
  const hosts = new Set(Object.values(DATA_CENTERS).map((dc) => `accounts.${dc.domain}`));
  if (zohoSignConfig.accountsUrlOverride) {
    hosts.add(new URL(zohoSignConfig.accountsUrlOverride).host.toLowerCase());
  }
  return hosts;
}

export function validateZohoSignConfig() {
  const problems = [];
  if (!DATA_CENTERS[zohoSignConfig.dataCenter]) {
    problems.push(`ZOHO_SIGN_DATA_CENTER must be one of: ${Object.keys(DATA_CENTERS).join(', ')}`);
  }
  if (!ENVIRONMENTS.includes(zohoSignConfig.environment)) {
    problems.push('ZOHO_SIGN_ENVIRONMENT must be "sandbox" or "production"');
  }
  if (!['grouped', 'flat'].includes(zohoSignConfig.fieldsFormat)) {
    problems.push('ZOHO_SIGN_FIELDS_FORMAT must be "grouped" or "flat"');
  }
  for (const [flag, on] of [
    ['ZOHO_SIGN_REQUIRE_AADHAAR', zohoSignConfig.requireAadhaar],
    ['ZOHO_SIGN_AADHAAR_DEFAULT', zohoSignConfig.aadhaarDefault],
  ]) {
    if (on && zohoSignConfig.dataCenter !== AADHAAR_DATA_CENTER) {
      problems.push(`${flag} needs ZOHO_SIGN_DATA_CENTER=${AADHAAR_DATA_CENTER}: Zoho offers Aadhaar eSign only in the India data centre`);
    }
  }
  return problems;
}

export function isZohoClientConfigured() {
  return Boolean(zohoSignConfig.clientId && zohoSignConfig.clientSecret && zohoSignConfig.redirectUri);
}
