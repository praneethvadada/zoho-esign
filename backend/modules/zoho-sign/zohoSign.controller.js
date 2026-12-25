import { config } from '../../config/index.js';
import { AADHAAR_DATA_CENTER, apiBaseUrl, isZohoClientConfigured, zohoSignConfig } from '../../config/zohoSign.config.js';
import { hasPermission } from '../../config/permissions.js';
import * as Document from '../../models/Document.js';
import * as DocumentSigner from '../../models/DocumentSigner.js';
import * as WebhookEvent from '../../models/WebhookEvent.js';
import * as ZohoSignConnection from '../../models/ZohoSignConnection.js';
import { randomToken, safeEqual } from '../../services/crypto.service.js';
import { isEmailConfigured } from '../../services/email.service.js';
import { ZohoAuthError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { publicSigner } from '../documents/documents.service.js';
import { serializeDocument } from '../documents/documents.controller.js';
import * as ZohoAuth from './zohoSign.auth.js';
import * as ZohoSign from './zohoSign.service.js';
import { syncDocument } from './zohoSign.sync.js';
import * as workflow from './zohoSign.workflow.js';

const STATE_COOKIE = 'zs_oauth_state';
const STATE_TTL_MS = 10 * 60 * 1000;

function settingsRedirect(params) {
  const url = new URL(`${config.frontendUrl}/settings/zoho`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

// ---------------------------------------------------------------------------
// OAuth connection
// ---------------------------------------------------------------------------

export async function connect(req, res) {
  if (!isZohoClientConfigured()) {
    throw new ZohoAuthError('Set ZOHO_SIGN_CLIENT_ID, ZOHO_SIGN_CLIENT_SECRET and ZOHO_SIGN_REDIRECT_URI before connecting.', { reason: 'not_configured' });
  }
  const state = randomToken(24);
  res.cookie(STATE_COOKIE, `${req.user.id}.${state}`, {
    httpOnly: true,
    secure: config.auth.cookieSecure,
    sameSite: 'lax', // must survive the top-level redirect back from Zoho
    maxAge: STATE_TTL_MS,
    path: '/api/zoho-sign/callback',
  });
  const url = ZohoAuth.buildAuthorizationUrl(state);
  if (req.query.format === 'json') return res.json({ url });
  return res.redirect(302, url);
}

export async function callback(req, res) {
  const { code, state, error } = req.query;
  const cookie = req.cookies?.[STATE_COOKIE] ?? '';
  res.clearCookie(STATE_COOKIE, { path: '/api/zoho-sign/callback' });

  if (error) return res.redirect(settingsRedirect({ error: String(error).slice(0, 100) }));
  const [cookieUserId, cookieState] = cookie.split('.');
  if (!state || !cookieState || !safeEqual(cookieState, state) || Number(cookieUserId) !== req.user.id) {
    logger.warn({ userId: req.user.id }, 'Zoho OAuth callback with invalid state');
    return res.redirect(settingsRedirect({ error: 'invalid_state' }));
  }
  if (!code) return res.redirect(settingsRedirect({ error: 'missing_code' }));

  try {
    const { dataCenter } = await ZohoAuth.completeConnection({
      code: String(code),
      accountsServerParam: req.query['accounts-server'] ? String(req.query['accounts-server']) : null,
      userId: req.user.id,
    });
    logger.info({ userId: req.user.id, dataCenter }, 'Zoho Sign connected');
    return res.redirect(settingsRedirect({ connected: '1' }));
  } catch (err) {
    logger.error({ err: err.message, reason: err.reason }, 'Zoho OAuth code exchange failed');
    return res.redirect(settingsRedirect({ error: err.reason || 'exchange_failed' }));
  }
}

export async function connectionStatus(req, res) {
  const configured = isZohoClientConfigured();
  const connection = await ZohoSignConnection.findActive();
  const creds = configured ? await ZohoAuth.resolveCredentials().catch(() => null) : null;
  const isAdmin = hasPermission(req.user, 'zoho:manage');

  const result = {
    configured,
    connected: Boolean(creds),
    source: creds?.source ?? null,
    environment: zohoSignConfig.environment,
    is_test_mode: zohoSignConfig.environment === 'sandbox',
    data_center: creds?.dataCenter ?? zohoSignConfig.dataCenter,
    connection_status: connection?.connection_status ?? (creds ? 'connected' : 'disconnected'),
    aadhaar: {
      available: (creds?.dataCenter ?? zohoSignConfig.dataCenter) === AADHAAR_DATA_CENTER,
      required: zohoSignConfig.requireAadhaar,
      default: zohoSignConfig.requireAadhaar || zohoSignConfig.aadhaarDefault,
    },
    embedded_signing: zohoSignConfig.embeddedSigning,
    email_configured: isEmailConfigured(),
  };
  if (isAdmin) {
    Object.assign(result, {
      api_base_url: apiBaseUrl(creds?.dataCenter),
      last_verified_at: connection?.last_verified_at ?? null,
      last_error: connection?.last_error ?? null,
      connected_at: connection?.created_at ?? null,
      webhook: {
        endpoint: `${config.appBaseUrl}/api/webhooks/zoho-sign`,
        secret_configured: Boolean(zohoSignConfig.webhookSecret),
        last_received_at: await WebhookEvent.lastReceivedAt(),
      },
      sync: { enabled: zohoSignConfig.syncEnabled, interval_seconds: zohoSignConfig.syncIntervalSeconds },
    });
    // Optional live check: refresh a token and make one cheap authenticated call.
    if (req.query.verify === 'true' && creds) {
      try {
        ZohoAuth.invalidate();
        await ZohoSign.getFieldTypes();
        result.verified = true;
        if (connection) await ZohoSignConnection.markStatus(connection.id, 'connected');
      } catch (err) {
        result.verified = false;
        result.verify_error = err.message;
      }
    }
  }
  res.json({ data: result });
}

export async function disconnect(_req, res) {
  await ZohoAuth.disconnect();
  res.json({ ok: true });
}

// ---------------------------------------------------------------------------
// Signing workflow
// ---------------------------------------------------------------------------

export async function sendForSignature(req, res) {
  const document = await workflow.sendForSignature({ documentId: req.document.id, settings: req.body, user: req.user, ip: req.ip });
  res.json({ data: serializeDocument(document, req.user), message: 'Document sent for signature' });
}

export async function signingStatus(req, res) {
  let document = req.document;
  const refreshRequested = req.query.refresh === 'true';
  const inFlightOrCompleted = [...Document.IN_FLIGHT_STATUSES, 'completed'].includes(document.document_status);
  const minGapMs = zohoSignConfig.manualRefreshMinSeconds * 1000;
  // minGapMs > 0 guard: DATETIME rounds to the second, so last_synced_at can sit slightly in the future.
  const fresh = minGapMs > 0 && document.last_synced_at && Date.now() - new Date(document.last_synced_at).getTime() < minGapMs;
  let refreshed = false;

  if (refreshRequested && inFlightOrCompleted && document.zoho_request_id && !fresh) {
    await syncDocument(document.id, { source: 'manual', throwOnError: true });
    document = await Document.findById(document.id);
    refreshed = true;
  }
  const signers = await DocumentSigner.listByDocument(document.id);
  res.json({
    data: {
      document_status: document.document_status,
      zoho_request_status: document.zoho_request_status,
      sent_at: document.sent_at,
      completed_at: document.completed_at,
      expires_at: document.expires_at,
      last_synced_at: document.last_synced_at,
      has_signed_file: Boolean(document.signed_file_path),
      has_certificate: Boolean(document.certificate_file_path),
      signers: signers.map(publicSigner),
      refreshed,
    },
  });
}

export async function remind(req, res) {
  await workflow.remind({ documentId: req.document.id, user: req.user, ip: req.ip });
  res.json({ ok: true, message: 'Reminder sent' });
}

export async function recall(req, res) {
  const document = await workflow.recall({ documentId: req.document.id, user: req.user, ip: req.ip, reason: req.body?.reason });
  res.json({ data: serializeDocument(document, req.user), message: 'Signing request recalled' });
}
