/**
 * Zoho OAuth 2.0: authorisation-code connect flow, refresh-token exchange and
 * an in-memory access-token cache.
 *
 * - Access tokens are never persisted (they live about one hour).
 * - Refresh tokens come from the DB (encrypted, created by the connect flow)
 *   or, as a fallback, from ZOHO_SIGN_REFRESH_TOKEN.
 * - Concurrent callers share a single in-flight refresh.
 *
 * Endpoints: https://www.zoho.com/sign/api/quick-start-with-zoho-sign-api.html
 *            https://www.zoho.com/accounts/protocol/oauth/multi-dc.html
 */
import {
  accountsUrlFor,
  allowedAccountsHosts,
  apiBaseUrl,
  dataCenterFromAccountsUrl,
  defaultAccountsUrl,
  isZohoClientConfigured,
  zohoSignConfig,
} from '../../config/zohoSign.config.js';
import * as ZohoSignConnection from '../../models/ZohoSignConnection.js';
import { decrypt, encrypt } from '../../services/crypto.service.js';
import { ZohoApiError, ZohoAuthError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';

/** Refresh this long before Zoho's stated expiry to avoid using a token as it dies. */
const EXPIRY_SKEW_MS = 120_000;
/** Zoho errors that mean the refresh token or client is unusable; retrying will not help. */
const FATAL_OAUTH_ERRORS = new Set(['invalid_code', 'invalid_client', 'invalid_client_secret', 'invalid_grant', 'unauthorized_client', 'access_denied']);

let tokenCache = null; // { accessToken, expiresAt, credentialKey }
let inflightRefresh = null;
let credentialsCache = null; // { value, expiresAt }

/**
 * Resolve the refresh token and where to use it.
 * @returns {Promise<null | {source:'database'|'environment', connectionId?:number, refreshToken:string, accountsUrl:string, dataCenter:string}>}
 */
export async function resolveCredentials() {
  if (credentialsCache && credentialsCache.expiresAt > Date.now()) return credentialsCache.value;
  let value = null;
  const connection = await ZohoSignConnection.findActive();
  if (connection) {
    value = {
      source: 'database',
      connectionId: Number(connection.id),
      refreshToken: decrypt(connection.encrypted_refresh_token),
      accountsUrl: connection.accounts_server,
      dataCenter: connection.data_center,
    };
  } else if (zohoSignConfig.refreshToken) {
    value = {
      source: 'environment',
      refreshToken: zohoSignConfig.refreshToken,
      accountsUrl: defaultAccountsUrl(),
      dataCenter: zohoSignConfig.dataCenter,
    };
  }
  credentialsCache = { value, expiresAt: Date.now() + 60_000 };
  return value;
}

/** Forget cached credentials and tokens (after connect/disconnect or a 401). */
export function invalidate({ credentials = false } = {}) {
  tokenCache = null;
  if (credentials) credentialsCache = null;
}

async function postToken(accountsUrl, params) {
  const url = `${accountsUrl}/oauth/v2/token`;
  let res;
  try {
    // Parameters go in the form body (not the query string) so secrets stay out of URLs and proxy logs.
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(zohoSignConfig.httpTimeoutMs),
    });
  } catch (err) {
    throw new ZohoApiError({ message: `Could not reach Zoho Accounts (${err.message})`, operation: 'oauth.token', retryable: true });
  }
  let body;
  try {
    body = await res.json();
  } catch {
    body = {};
  }
  // Zoho Accounts may return HTTP 200 with an "error" field, so check both.
  if (!res.ok || body.error) {
    const code = body.error || `http_${res.status}`;
    if (FATAL_OAUTH_ERRORS.has(code)) {
      throw new ZohoAuthError(`Zoho rejected the OAuth credentials (${code}). Reconnect Zoho Sign.`, { reason: code });
    }
    throw new ZohoApiError({
      message: `Zoho Accounts token request failed (${code})`,
      httpStatus: res.status,
      operation: 'oauth.token',
      retryable: res.status >= 500 || res.status === 429,
    });
  }
  return body;
}

async function refreshAccessToken(creds) {
  const attempts = Math.max(1, zohoSignConfig.maxRetries);
  let lastErr;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const body = await postToken(creds.accountsUrl, {
        grant_type: 'refresh_token',
        refresh_token: creds.refreshToken,
        client_id: zohoSignConfig.clientId,
        client_secret: zohoSignConfig.clientSecret,
        redirect_uri: zohoSignConfig.redirectUri,
      });
      if (!body.access_token) throw new ZohoApiError({ message: 'Zoho returned no access_token', operation: 'oauth.token' });
      const expiresInSec = Number(body.expires_in) || 3600;
      logger.info({ source: creds.source, expiresInSec }, 'Zoho access token refreshed');
      if (creds.connectionId) await ZohoSignConnection.markStatus(creds.connectionId, 'connected');
      return { accessToken: body.access_token, expiresAt: Date.now() + expiresInSec * 1000 };
    } catch (err) {
      lastErr = err;
      if (err instanceof ZohoAuthError) {
        if (creds.connectionId) await ZohoSignConnection.markStatus(creds.connectionId, 'error', err.message);
        throw err;
      }
      if (!err.retryable || attempt === attempts - 1) break;
      await new Promise((r) => setTimeout(r, zohoSignConfig.retryBaseDelayMs * 2 ** attempt));
    }
  }
  throw lastErr;
}

/**
 * Get a valid access token, refreshing if needed.
 * @returns {Promise<{accessToken:string, dataCenter:string, apiBase:string}>}
 */
export async function getAccessToken({ forceRefresh = false } = {}) {
  if (!isZohoClientConfigured()) {
    throw new ZohoAuthError('Zoho Sign is not configured. Set ZOHO_SIGN_CLIENT_ID, ZOHO_SIGN_CLIENT_SECRET and ZOHO_SIGN_REDIRECT_URI.', { reason: 'not_configured' });
  }
  const creds = await resolveCredentials();
  if (!creds) {
    throw new ZohoAuthError('Zoho Sign is not connected. An administrator must connect a Zoho account.', { reason: 'not_connected' });
  }
  const credentialKey = `${creds.source}:${creds.connectionId ?? 'env'}`;
  const context = { dataCenter: creds.dataCenter, apiBase: apiBaseUrl(creds.dataCenter) };

  if (!forceRefresh && tokenCache && tokenCache.credentialKey === credentialKey && tokenCache.expiresAt - EXPIRY_SKEW_MS > Date.now()) {
    return { accessToken: tokenCache.accessToken, ...context };
  }
  if (!inflightRefresh) {
    inflightRefresh = refreshAccessToken(creds)
      .then((token) => {
        tokenCache = { ...token, credentialKey };
        return token;
      })
      .finally(() => {
        inflightRefresh = null;
      });
  }
  const token = await inflightRefresh;
  return { accessToken: token.accessToken, ...context };
}

// ---------------------------------------------------------------------------
// Authorisation-code connect flow
// ---------------------------------------------------------------------------

export function buildAuthorizationUrl(state) {
  const url = new URL(`${defaultAccountsUrl()}/oauth/v2/auth`);
  url.searchParams.set('scope', zohoSignConfig.scopes);
  url.searchParams.set('client_id', zohoSignConfig.clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', zohoSignConfig.redirectUri);
  // offline + consent so Zoho issues a refresh token every time an admin connects.
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('state', state);
  return url.toString();
}

/**
 * Pick the accounts server for the code exchange. Zoho appends
 * "accounts-server" to the redirect for multi-DC accounts; it is only trusted
 * if it is a known Zoho Accounts host, so the client secret is never sent to an
 * attacker-chosen URL.
 */
export function resolveCallbackAccountsServer(accountsServerParam) {
  if (!accountsServerParam) {
    return { accountsUrl: defaultAccountsUrl(), dataCenter: zohoSignConfig.dataCenter };
  }
  let parsed;
  try {
    parsed = new URL(accountsServerParam);
  } catch {
    throw new ZohoAuthError('Invalid accounts-server in OAuth callback', { reason: 'bad_accounts_server' });
  }
  if (parsed.protocol !== 'https:' || !allowedAccountsHosts().has(parsed.host.toLowerCase())) {
    throw new ZohoAuthError('Untrusted accounts-server in OAuth callback', { reason: 'untrusted_accounts_server' });
  }
  const accountsUrl = `${parsed.protocol}//${parsed.host}`;
  const dataCenter = dataCenterFromAccountsUrl(accountsUrl) ?? zohoSignConfig.dataCenter;
  return { accountsUrl, dataCenter };
}

/** Exchange an authorisation code and store the encrypted refresh token. */
export async function completeConnection({ code, accountsServerParam, userId }) {
  const { accountsUrl, dataCenter } = resolveCallbackAccountsServer(accountsServerParam);
  const body = await postToken(accountsUrl, {
    grant_type: 'authorization_code',
    code,
    client_id: zohoSignConfig.clientId,
    client_secret: zohoSignConfig.clientSecret,
    redirect_uri: zohoSignConfig.redirectUri,
  });
  if (!body.refresh_token) {
    throw new ZohoAuthError('Zoho did not return a refresh token. Remove the app from your Zoho account’s connected apps and connect again.', { reason: 'no_refresh_token' });
  }
  const connectionId = await ZohoSignConnection.createConnection({
    encryptedRefreshToken: encrypt(body.refresh_token),
    dataCenter,
    accountsServer: accountsUrl,
    environment: zohoSignConfig.environment,
    scopes: zohoSignConfig.scopes,
    connectedBy: userId,
  });
  invalidate({ credentials: true });
  if (body.access_token) {
    tokenCache = {
      accessToken: body.access_token,
      expiresAt: Date.now() + (Number(body.expires_in) || 3600) * 1000,
      credentialKey: `database:${connectionId}`,
    };
  }
  return { connectionId, dataCenter };
}

/** Revoke the stored refresh token at Zoho (best effort) and mark the connection disconnected. */
export async function disconnect() {
  const connection = await ZohoSignConnection.findActive();
  if (connection) {
    try {
      const token = decrypt(connection.encrypted_refresh_token);
      const accountsUrl = connection.accounts_server || accountsUrlFor(connection.data_center);
      await fetch(`${accountsUrl}/oauth/v2/token/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token }),
        signal: AbortSignal.timeout(zohoSignConfig.httpTimeoutMs),
      });
    } catch (err) {
      logger.warn({ err: err.message }, 'Refresh token revoke failed; disconnecting locally anyway');
    }
  }
  await ZohoSignConnection.disconnectAll();
  invalidate({ credentials: true });
}

/** Test-only: reset module state between test cases. */
export function _resetForTests() {
  tokenCache = null;
  inflightRefresh = null;
  credentialsCache = null;
}
