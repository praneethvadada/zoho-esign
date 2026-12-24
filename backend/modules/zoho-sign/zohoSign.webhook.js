/**
 * Zoho Sign webhook receiver.
 *
 * Security (https://help.zoho.com/portal/en/kb/zoho-sign/admin-guide/webhooks/articles/securing-zoho-sign-webhooks-with-hmac-authentication):
 *   X-ZS-WEBHOOK-SIGNATURE = base64( HMAC-SHA256( key = secret, message = raw body ) )
 * The raw body bytes are verified before any JSON parsing, as Zoho advises.
 *
 * Flow: verify → de-duplicate (SHA-256 of body) → store → 200 → process async.
 * Processing records recipient-level events, then triggers a debounced
 * GET /requests/{id} so the document status always comes from Zoho's API.
 */
import crypto from 'node:crypto';
import express from 'express';
import { config } from '../../config/index.js';
import { zohoSignConfig } from '../../config/zohoSign.config.js';
import { withTransaction } from '../../db/pool.js';
import * as Document from '../../models/Document.js';
import * as DocumentActivity from '../../models/DocumentActivity.js';
import * as DocumentSigner from '../../models/DocumentSigner.js';
import * as WebhookEvent from '../../models/WebhookEvent.js';
import { safeEqual, sha256 } from '../../services/crypto.service.js';
import { logger } from '../../utils/logger.js';
import { notifyOwner } from '../notifications/notification.service.js';
import { WEBHOOK_OPERATIONS, fromZohoTime } from './zohoSign.constants.js';
import { applySignerTransition, scheduleSync } from './zohoSign.sync.js';

/** Keep the exact bytes; JSON parsing would reorder/normalise and break the HMAC. */
export const rawWebhookBody = express.raw({ type: () => true, limit: '1mb' });

export function computeSignature(rawBody, secret) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('base64');
}

/**
 * @returns {{ok:boolean, reason?:string}}
 */
export function verifyWebhookSignature({ rawBody, signature, timestamp, now = Date.now(), secret = zohoSignConfig.webhookSecret }) {
  if (!secret) {
    if (!config.isProd && zohoSignConfig.webhookAllowUnsigned) return { ok: true, reason: 'unsigned_allowed_in_dev' };
    return { ok: false, reason: 'secret_not_configured' };
  }
  if (!signature) return { ok: false, reason: 'missing_signature' };
  if (zohoSignConfig.webhookMaxAgeSeconds > 0 && timestamp) {
    const ts = Number(timestamp);
    const ms = ts < 1e12 ? ts * 1000 : ts;
    if (!Number.isFinite(ms) || Math.abs(now - ms) > zohoSignConfig.webhookMaxAgeSeconds * 1000) {
      return { ok: false, reason: 'stale_timestamp' };
    }
  }
  const expected = computeSignature(rawBody, secret);
  return safeEqual(expected, String(signature).trim()) ? { ok: true } : { ok: false, reason: 'bad_signature' };
}

/** Pull the fields we use out of a webhook payload without assuming optional keys exist. */
export function parseWebhookPayload(payload) {
  const requests = payload?.requests ?? {};
  const notifications = payload?.notifications ?? {};
  return {
    requestId: requests.request_id != null ? String(requests.request_id) : null,
    requestStatus: requests.request_status ?? null,
    operationType: notifications.operation_type ?? null,
    actionId: notifications.action_id != null ? String(notifications.action_id) : null,
    performedByEmail: notifications.performed_by_email ? String(notifications.performed_by_email).toLowerCase() : null,
    performedByName: notifications.performed_by_name ?? null,
    performedAt: fromZohoTime(notifications.performed_at),
    reason: notifications.reason || null,
  };
}

export async function processWebhookEvent(eventId, event) {
  try {
    if (!event.requestId) {
      await WebhookEvent.markProcessed(eventId, 'ignored', 'No request_id in payload');
      return;
    }
    const document = await Document.findByZohoRequestId(event.requestId);
    if (!document) {
      await WebhookEvent.markProcessed(eventId, 'ignored', 'request_id does not belong to this application');
      return;
    }
    const op = WEBHOOK_OPERATIONS[event.operationType];
    if (!op) logger.info({ operationType: event.operationType }, 'Unhandled Zoho webhook operation type; syncing status instead');

    const notifications = await withTransaction(async (conn) => {
      const locked = await Document.findById(document.id, conn, { forUpdate: true });
      const produced = [];
      if (op?.signerStatus) {
        const signers = await DocumentSigner.listByDocument(document.id, conn);
        const signer =
          (event.actionId && signers.find((s) => String(s.action_id) === event.actionId)) ||
          (event.performedByEmail && signers.find((s) => s.recipient_email === event.performedByEmail && s.action_type !== 'VIEW')) ||
          null;
        if (signer) {
          // A SIGN event for an approver is an approval.
          const status = op.signerStatus === 'SIGNED' && signer.action_type === 'APPROVER' ? 'APPROVED' : op.signerStatus;
          produced.push(...(await applySignerTransition(conn, locked, signer, status, { at: event.performedAt, reason: event.reason, source: 'webhook' })));
        }
      } else if (op?.activity === 'recipient_forwarded') {
        await DocumentActivity.log(
          {
            documentId: document.id,
            type: op.activity,
            description: `${event.performedByName ?? event.performedByEmail ?? 'A recipient'} ${op.label}`,
            actor: { type: 'recipient', email: event.performedByEmail },
            metadata: { source: 'webhook', action_id: event.actionId },
          },
          conn,
        );
      }
      // The webhook stream is healthy for this document: push the fallback poll out.
      await Document.update(document.id, { next_sync_at: new Date(Date.now() + zohoSignConfig.syncIntervalSeconds * 1000) }, conn);
      return produced;
    });

    for (const n of notifications) await notifyOwner(document, n);
    await WebhookEvent.markProcessed(eventId, 'processed');
    // Document-level status always comes from the API, not the webhook body.
    scheduleSync(document.id);
  } catch (err) {
    logger.error({ err, eventId }, 'Failed to process Zoho webhook event');
    await WebhookEvent.markProcessed(eventId, 'failed', err.message).catch(() => {});
  }
}

export async function handleZohoWebhook(req, res) {
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const verdict = verifyWebhookSignature({
    rawBody,
    signature: req.get('x-zs-webhook-signature'),
    timestamp: req.get('x-zs-webhook-timestamp'),
  });
  if (!verdict.ok) {
    logger.warn({ reason: verdict.reason, ip: req.ip }, 'Rejected Zoho webhook');
    const status = verdict.reason === 'secret_not_configured' ? 503 : 401;
    return res.status(status).json({ error: { code: 'WEBHOOK_REJECTED', message: 'Webhook verification failed' } });
  }

  let payload;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    logger.warn({ contentType: req.get('content-type') }, 'Zoho webhook body is not JSON');
    return res.status(400).json({ error: { code: 'BAD_PAYLOAD', message: 'Expected a JSON body' } });
  }

  const event = parseWebhookPayload(payload);
  const eventId = await WebhookEvent.insertIfNew({
    hash: sha256(rawBody),
    requestId: event.requestId,
    operationType: event.operationType,
    actionId: event.actionId,
    performedByEmail: event.performedByEmail,
    performedAt: event.performedAt,
    payload,
  });
  if (!eventId) return res.status(200).json({ status: 'duplicate' });

  // Acknowledge quickly; Zoho should not wait on our API calls.
  res.status(200).json({ status: 'received' });
  setImmediate(() => processWebhookEvent(eventId, event));
  return undefined;
}
