/**
 * Low-level Zoho Sign HTTP client.
 *
 * - Adds "Authorization: Zoho-oauthtoken <token>".
 * - On HTTP 401, refreshes the token once and retries (safe for any method:
 *   the request was rejected before processing).
 * - Retries 429/5xx/network errors with exponential backoff, but only for
 *   idempotent operations. Create and submit are never retried blindly,
 *   which would risk duplicate envelopes.
 * - Normalises Zoho's {code, status, message} error envelope into ZohoApiError.
 */
import { apiBaseUrl, zohoSignConfig } from '../../config/zohoSign.config.js';
import { ZohoApiError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { getAccessToken, invalidate } from './zohoSign.auth.js';

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const MAX_RETRY_AFTER_MS = 30_000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function backoffDelay(attempt, retryAfterHeader) {
  const retryAfter = Number(retryAfterHeader);
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter * 1000, MAX_RETRY_AFTER_MS);
  const base = zohoSignConfig.retryBaseDelayMs * 2 ** attempt;
  return Math.min(base + Math.random() * base * 0.25, 8_000);
}

function buildBody({ form, multipart, json }) {
  if (multipart) return { body: multipart, headers: {} }; // fetch sets the multipart boundary
  if (form) return { body: new URLSearchParams(form), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } };
  if (json) return { body: JSON.stringify(json), headers: { 'Content-Type': 'application/json' } };
  return { body: undefined, headers: {} };
}

/**
 * @param {string} operation short name for logs/errors, e.g. "requests.create"
 * @param {object} opts
 * @param {'GET'|'POST'|'PUT'|'DELETE'} opts.method
 * @param {string} opts.path path below /api/v1, e.g. "/requests/123"
 * @param {object} [opts.query]
 * @param {object} [opts.form] application/x-www-form-urlencoded fields
 * @param {FormData} [opts.multipart] multipart body (must be rebuildable: pass a factory via multipartFactory for retries)
 * @param {() => FormData} [opts.multipartFactory]
 * @param {boolean} [opts.idempotent] allow retries on 429/5xx/network errors (defaults to GET only)
 * @param {'json'|'binary'} [opts.responseType]
 * @param {'sandbox'|'production'} [opts.environment] where the document was sent; defaults to the current setting
 */
export async function zohoRequest(operation, opts) {
  const { method = 'GET', path, query, responseType = 'json' } = opts;
  const idempotent = opts.idempotent ?? method === 'GET';
  const maxAttempts = idempotent ? Math.max(1, zohoSignConfig.maxRetries + 1) : 1;
  let refreshedAfter401 = false;

  for (let attempt = 0; ; attempt++) {
    const { accessToken, dataCenter } = await getAccessToken({ forceRefresh: false });
    const url = new URL(`${apiBaseUrl(dataCenter, opts.environment ?? undefined)}${path}`);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const { body, headers } = buildBody({
      form: opts.form,
      multipart: opts.multipartFactory ? opts.multipartFactory() : opts.multipart,
      json: opts.json,
    });

    const started = Date.now();
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: { Authorization: `Zoho-oauthtoken ${accessToken}`, Accept: responseType === 'json' ? 'application/json' : '*/*', ...headers },
        body,
        signal: AbortSignal.timeout(zohoSignConfig.httpTimeoutMs),
      });
    } catch (err) {
      const canRetry = idempotent && attempt + 1 < maxAttempts;
      logger.warn({ operation, attempt, err: err.message, canRetry }, 'Zoho Sign request failed (network)');
      if (canRetry) {
        await sleep(backoffDelay(attempt));
        continue;
      }
      throw new ZohoApiError({ message: `Could not reach Zoho Sign (${err.name === 'TimeoutError' ? 'timeout' : err.message})`, operation, retryable: true });
    }

    logger.debug({ operation, status: res.status, ms: Date.now() - started }, 'Zoho Sign response');

    if (res.status === 401 && !refreshedAfter401) {
      refreshedAfter401 = true;
      invalidate();
      await getAccessToken({ forceRefresh: true });
      attempt--; // the 401 retry does not count against the retry budget
      continue;
    }

    if (RETRYABLE_STATUS.has(res.status) && idempotent && attempt + 1 < maxAttempts) {
      const delay = backoffDelay(attempt, res.headers.get('retry-after'));
      logger.warn({ operation, status: res.status, attempt, delay }, 'Zoho Sign request will be retried');
      await res.arrayBuffer().catch(() => {});
      await sleep(delay);
      continue;
    }

    const contentType = res.headers.get('content-type') || '';

    if (responseType === 'binary' && res.ok && !contentType.includes('application/json')) {
      const buffer = Buffer.from(await res.arrayBuffer());
      return { buffer, contentType, contentDisposition: res.headers.get('content-disposition') };
    }

    const text = await res.text();
    let data;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { message: text.slice(0, 300) };
    }

    // Zoho's envelope: { code: 0, status: "success", message, ... } or { code: <n>, status: "failure", message }
    const failed = !res.ok || data.status === 'failure' || (typeof data.code === 'number' && data.code !== 0);
    if (failed) {
      throw new ZohoApiError({
        message: data.message || `HTTP ${res.status}`,
        httpStatus: res.status,
        zohoCode: data.code,
        operation,
        retryable: RETRYABLE_STATUS.has(res.status),
        body: data,
      });
    }
    return data;
  }
}
