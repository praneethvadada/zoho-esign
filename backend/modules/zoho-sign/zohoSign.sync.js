/**
 * Keeps local state in step with Zoho Sign.
 *
 * - syncDocument(): fetch GET /requests/{id} and reconcile document + signer status.
 * - applySignerTransition(): the single place that records a recipient's progress
 *   (used by both sync and webhooks, so activity is logged exactly once).
 * - fetchCompletedFiles(): store the signed PDF and completion certificate once.
 * - Scheduler: fallback polling for in-flight documents, so missed webhooks
 *   are recovered. Only due documents are polled, with backoff on failure.
 */
import { zohoSignConfig, isZohoClientConfigured } from '../../config/zohoSign.config.js';
import { withNamedLock, withTransaction } from '../../db/pool.js';
import * as Document from '../../models/Document.js';
import * as DocumentActivity from '../../models/DocumentActivity.js';
import * as DocumentSigner from '../../models/DocumentSigner.js';
import * as storage from '../../services/storage.service.js';
import { logger } from '../../utils/logger.js';
import { NOTIFICATION_TYPES, notifyOwner } from '../notifications/notification.service.js';
import { inviteDueSigners, sendDueReminders } from '../signing/signingLinks.service.js';
import { signingChanged } from '../signing/signingEvents.js';
import { resolveCredentials } from './zohoSign.auth.js';
import { fromZohoTime, mapRequestStatus, nextSigners, normaliseActionStatus } from './zohoSign.constants.js';
import * as ZohoSign from './zohoSign.service.js';

const SIGNER_STATUS_RANK = { PENDING: 0, UNOPENED: 1, VIEWED: 2, SIGNED: 3, APPROVED: 3, DECLINED: 3 };
const STUCK_SENDING_MINUTES = 10;
const MAX_SYNC_BACKOFF_SECONDS = 6 * 3600;

const inFlightSyncs = new Map(); // documentId -> Promise (coalesces concurrent syncs)
const pendingTimers = new Map(); // documentId -> Timeout (webhook debounce)
let schedulerTimer = null;

function nextSyncAt(failures = 0) {
  const base = zohoSignConfig.syncIntervalSeconds;
  const seconds = Math.min(base * 2 ** failures, MAX_SYNC_BACKOFF_SECONDS);
  return new Date(Date.now() + seconds * 1000);
}

function signerLabel(signer) {
  return `${signer.recipient_name} (${signer.recipient_email})`;
}

/** Would moving from current to next be a step backwards (e.g. a late "viewed" after "signed")? */
export function isRegression(current, next) {
  return (SIGNER_STATUS_RANK[next] ?? 0) <= (SIGNER_STATUS_RANK[current] ?? 0);
}

/**
 * Record a recipient's progress. Mutates `signer`, writes the audit entry and
 * returns notifications to send after the transaction commits.
 */
export async function applySignerTransition(conn, document, signer, nextStatus, { at = null, reason = null, source }) {
  if (!nextStatus || signer.action_status === nextStatus || isRegression(signer.action_status, nextStatus)) return [];
  const when = at ?? new Date();
  const patch = { action_status: nextStatus };
  const notifications = [];
  let activity;

  switch (nextStatus) {
    case 'VIEWED':
      patch.viewed_at = signer.viewed_at ?? when;
      activity = { type: 'recipient_viewed', description: `${signerLabel(signer)} viewed the document` };
      break;
    case 'SIGNED':
    case 'APPROVED': {
      patch.signed_at = when;
      patch.viewed_at = signer.viewed_at ?? when;
      const verb = nextStatus === 'APPROVED' ? 'approved' : 'signed';
      activity = { type: `recipient_${verb}`, description: `${signerLabel(signer)} ${verb} the document` };
      notifications.push({
        type: NOTIFICATION_TYPES.RECIPIENT_SIGNED,
        title: `${signer.recipient_name} ${verb} "${document.document_name}"`,
        message: `${signerLabel(signer)} ${verb} "${document.document_name}".`,
      });
      break;
    }
    case 'DECLINED':
      patch.declined_at = when;
      patch.decline_reason = reason ? String(reason).slice(0, 1000) : signer.decline_reason;
      activity = {
        type: 'recipient_declined',
        description: `${signerLabel(signer)} declined to sign${reason ? `: "${String(reason).slice(0, 300)}"` : ''}`,
      };
      break;
    default:
      activity = { type: 'recipient_status', description: `${signerLabel(signer)} is now ${nextStatus}` };
  }

  await DocumentSigner.updateStatus(signer.id, patch, conn);
  Object.assign(signer, patch);
  await DocumentActivity.log(
    {
      documentId: document.id,
      type: activity.type,
      description: activity.description,
      actor: { type: 'recipient', email: signer.recipient_email },
      metadata: { source, action_id: signer.action_id, ...(reason ? { reason } : {}) },
    },
    conn,
  );
  return notifications;
}

export function pendingNotification(document, signers) {
  const next = nextSigners(document, signers);
  if (!next.length) return null;
  const names = next.map((s) => s.recipient_name).join(', ');
  return {
    type: NOTIFICATION_TYPES.SIGNING_PENDING,
    title: `Waiting for ${names}`,
    message: `"${document.document_name}" is waiting for ${next.map(signerLabel).join(', ')}.`,
  };
}

function statusNotification(document, status, signers) {
  const name = `"${document.document_name}"`;
  switch (status) {
    case 'completed':
      return { type: NOTIFICATION_TYPES.DOCUMENT_COMPLETED, title: `${name} is fully signed`, message: `All recipients have completed ${name}. The signed copy is available to download.` };
    case 'declined': {
      const decliner = signers.find((s) => s.action_status === 'DECLINED');
      const who = decliner ? signerLabel(decliner) : 'A recipient';
      const why = decliner?.decline_reason ? ` Reason: "${decliner.decline_reason}"` : '';
      return { type: NOTIFICATION_TYPES.DOCUMENT_DECLINED, title: `${name} was declined`, message: `${who} declined ${name}.${why}` };
    }
    case 'expired':
      return { type: NOTIFICATION_TYPES.DOCUMENT_EXPIRED, title: `${name} expired`, message: `${name} expired before all recipients signed.` };
    case 'recalled':
      return { type: NOTIFICATION_TYPES.DOCUMENT_RECALLED, title: `${name} was recalled`, message: `${name} was recalled in Zoho Sign.` };
    default:
      return null;
  }
}

const STATUS_ACTIVITY = {
  completed: 'All recipients completed the document',
  declined: 'Signing ended because a recipient declined',
  expired: 'The signing request expired',
  recalled: 'The signing request was recalled in Zoho Sign',
  partially_signed: 'The document is partially signed',
  awaiting_signature: 'The document is awaiting signatures',
};

/**
 * Reconcile a Zoho request-details payload into the database.
 * @returns {Promise<{previousStatus:string, status:string, changed:boolean}>}
 */
export async function applyRequestDetails(documentId, details, { source }) {
  const notifications = [];
  const outcome = await withTransaction(async (conn) => {
    const document = await Document.findById(documentId, conn, { forUpdate: true });
    if (!document) return null;
    const signers = await DocumentSigner.listByDocument(documentId, conn);
    const byActionId = new Map(signers.filter((s) => s.action_id).map((s) => [String(s.action_id), s]));
    let anySigned = false;

    for (const action of details.actions ?? []) {
      const signer =
        byActionId.get(String(action.action_id)) ??
        signers.find((s) => s.recipient_email === String(action.recipient_email ?? '').toLowerCase() && s.action_type === action.action_type);
      if (!signer) {
        logger.warn({ documentId, actionId: action.action_id }, 'Zoho action does not match any local recipient (forwarded/reassigned?)');
        continue;
      }
      if (!signer.action_id && action.action_id) await DocumentSigner.updateStatus(signer.id, { action_id: String(action.action_id) }, conn);
      const next = normaliseActionStatus(action.action_status, signer.action_type);
      const produced = await applySignerTransition(conn, document, signer, next, { source });
      if (produced.length) anySigned = true;
      notifications.push(...produced);
    }

    const previousStatus = document.document_status;
    const isTerminal = Document.TERMINAL_STATUSES.includes(previousStatus);
    const mapped = mapRequestStatus(details.request_status, signers);
    if (mapped === null && details.request_status) {
      logger.warn({ documentId, requestStatus: details.request_status }, 'Unrecognised Zoho request_status; keeping current status');
    }
    const status = !isTerminal && mapped ? mapped : previousStatus;
    const changed = status !== previousStatus;

    const patch = {
      zoho_request_status: details.request_status ?? document.zoho_request_status,
      expires_at: fromZohoTime(details.expire_by) ?? document.expires_at,
      last_synced_at: new Date(),
      sync_failures: 0,
      next_sync_at: Document.IN_FLIGHT_STATUSES.includes(status) ? nextSyncAt(0) : null,
    };
    if (changed) {
      patch.document_status = status;
      if (status === 'completed') patch.completed_at = fromZohoTime(details.action_time) ?? new Date();
      await DocumentActivity.log(
        { documentId, type: `status_${status}`, description: STATUS_ACTIVITY[status] ?? `Status changed to ${status}`, actor: { type: 'zoho' }, metadata: { source, from: previousStatus, zoho_status: details.request_status } },
        conn,
      );
      const n = statusNotification(document, status, signers);
      if (n) notifications.push(n);
    }
    // After a signature in a still-open sequential request, tell the owner who is next.
    if (anySigned && Document.IN_FLIGHT_STATUSES.includes(status) && document.is_sequential) {
      const pending = pendingNotification(document, signers);
      if (pending) notifications.push(pending);
    }
    await Document.update(documentId, patch, conn);
    return { document, previousStatus, status, changed };
  });

  if (!outcome) return null;
  for (const n of notifications) await notifyOwner(outcome.document, n);
  if (outcome.changed) await signingChanged(documentId, outcome.status);
  // Sequential embedded signing: once someone signs, email the link to whoever is next.
  if (outcome.document.signing_mode === 'embedded') {
    await inviteDueSigners(documentId).catch((err) => logger.error({ err, documentId }, 'Could not email signing links'));
  }
  return { previousStatus: outcome.previousStatus, status: outcome.status, changed: outcome.changed };
}

async function recordSyncFailure(documentId, err) {
  const document = await Document.findById(documentId);
  if (!document) return;
  const failures = (document.sync_failures ?? 0) + 1;
  await Document.update(documentId, { sync_failures: failures, next_sync_at: nextSyncAt(failures) });
  logger.warn({ documentId, failures, err: err.message }, 'Zoho status sync failed; backing off');
}

/**
 * Fetch and apply the current Zoho status of one document. Concurrent calls
 * for the same document share one API request.
 */
export async function syncDocument(documentId, { source = 'scheduler', throwOnError = false } = {}) {
  const id = Number(documentId);
  if (inFlightSyncs.has(id)) return inFlightSyncs.get(id);
  const run = (async () => {
    const document = await Document.findById(id);
    if (!document?.zoho_request_id || document.document_status === 'draft') return { skipped: true };
    let details;
    try {
      details = await ZohoSign.getRequest(document.zoho_request_id, document.zoho_environment);
    } catch (err) {
      await recordSyncFailure(id, err);
      if (throwOnError) throw err;
      return { error: err.message };
    }
    const result = await applyRequestDetails(id, details, { source });
    if (result?.status === 'completed') await fetchCompletedFiles(id);
    return result;
  })().finally(() => inFlightSyncs.delete(id));
  inFlightSyncs.set(id, run);
  return run;
}

/** Debounced sync used after webhooks so a burst of events costs one API call. */
export function scheduleSync(documentId, delayMs = zohoSignConfig.webhookSyncDebounceMs) {
  const id = Number(documentId);
  clearTimeout(pendingTimers.get(id));
  const timer = setTimeout(() => {
    pendingTimers.delete(id);
    syncDocument(id, { source: 'webhook' }).catch((err) => logger.error({ err, documentId: id }, 'Webhook-triggered sync failed'));
  }, delayMs);
  timer.unref?.();
  pendingTimers.set(id, timer);
}

function looksLikeZip(buffer, contentType) {
  return /zip/i.test(contentType ?? '') || (buffer[0] === 0x50 && buffer[1] === 0x4b);
}

/**
 * Download and store the signed document and completion certificate, once.
 * Originals are never modified; signed files are written to new read-only paths.
 */
export async function fetchCompletedFiles(documentId) {
  const id = Number(documentId);
  return withNamedLock(`zs_files_${id}`, async () => {
    const document = await Document.findById(id);
    if (!document || document.document_status !== 'completed' || !document.zoho_request_id) return { skipped: true };
    const result = { signed: Boolean(document.signed_file_path), certificate: Boolean(document.certificate_file_path) };
    let failed = false;

    if (!document.signed_file_path) {
      try {
        const file = await ZohoSign.downloadSignedDocument(document.zoho_request_id, document.zoho_environment);
        const isZip = looksLikeZip(file.buffer, file.contentType);
        const saved = await storage.save('signed', isZip ? '.zip' : '.pdf', file.buffer);
        await Document.update(id, { signed_file_path: saved.key, signed_file_sha256: saved.sha256, signed_mime_type: isZip ? 'application/zip' : 'application/pdf' });
        await DocumentActivity.log({ documentId: id, type: 'signed_document_stored', description: 'Signed document downloaded from Zoho Sign and stored', actor: { type: 'system' }, metadata: { sha256: saved.sha256, size: saved.size } });
        result.signed = true;
      } catch (err) {
        failed = true;
        logger.error({ err: err.message, documentId: id }, 'Could not download the signed document');
      }
    }

    if (!document.certificate_file_path) {
      try {
        const file = await ZohoSign.downloadCompletionCertificate(document.zoho_request_id, document.zoho_environment);
        const saved = await storage.save('certificates', '.pdf', file.buffer);
        await Document.update(id, { certificate_file_path: saved.key, certificate_file_sha256: saved.sha256 });
        await DocumentActivity.log({ documentId: id, type: 'certificate_stored', description: 'Completion certificate downloaded from Zoho Sign and stored', actor: { type: 'system' }, metadata: { sha256: saved.sha256, size: saved.size } });
        result.certificate = true;
      } catch (err) {
        failed = true;
        logger.error({ err: err.message, documentId: id }, 'Could not download the completion certificate');
      }
    }

    if (failed) await Document.update(id, { file_fetch_attempts: (document.file_fetch_attempts ?? 0) + 1 });
    return result;
  });
}

/** A document stuck in "sending" (crash mid-send): find out what actually happened at Zoho. */
export async function recoverStuckSending(documentId) {
  const document = await Document.findById(documentId);
  if (!document || document.document_status !== 'sending') return;
  const fail = (message) =>
    Document.update(documentId, { document_status: 'failed', last_error: message }, undefined, { whereStatusIn: ['sending'] });

  if (!document.zoho_request_id) return fail('Sending was interrupted before Zoho Sign received the document. Review and send again.');
  try {
    const details = await ZohoSign.getRequest(document.zoho_request_id, document.zoho_environment);
    if (String(details.request_status).toLowerCase() === 'draft') {
      return fail('Sending was interrupted before the request was submitted. Review and send again.');
    }
    // Zoho has it: treat it as sent, then reconcile normally.
    await Document.update(documentId, { document_status: 'awaiting_signature', sent_at: document.sent_at ?? new Date() }, undefined, { whereStatusIn: ['sending'] });
    await DocumentActivity.log({ documentId, type: 'send_recovered', description: 'Recovered an interrupted send: Zoho Sign had already received the request', actor: { type: 'system' } });
    await applyRequestDetails(documentId, details, { source: 'recovery' });
  } catch (err) {
    logger.error({ err: err.message, documentId }, 'Could not recover a document stuck in sending');
  }
}

/** One scheduler pass. Only one instance runs at a time across processes (MySQL named lock). */
export async function runSyncCycle() {
  return withNamedLock('zoho_sign_sync_cycle', async () => {
    if (!isZohoClientConfigured()) return { skipped: 'not_configured' };
    const creds = await resolveCredentials().catch(() => null);
    if (!creds) return { skipped: 'not_connected' };

    const summary = { recovered: 0, synced: 0, files: 0, reminders: 0 };
    for (const { id } of await Document.findStuckSending(STUCK_SENDING_MINUTES)) {
      await recoverStuckSending(id);
      summary.recovered++;
    }
    for (const { id } of await Document.findDueForSync(zohoSignConfig.syncBatchSize)) {
      await syncDocument(id, { source: 'scheduler' });
      summary.synced++;
    }
    for (const { id } of await Document.findCompletedMissingFiles(zohoSignConfig.syncBatchSize, zohoSignConfig.maxFileFetchAttempts)) {
      await fetchCompletedFiles(id);
      summary.files++;
    }
    summary.reminders = await sendDueReminders(zohoSignConfig.syncBatchSize);
    if (summary.recovered || summary.synced || summary.files || summary.reminders) logger.info(summary, 'Zoho Sign sync cycle finished');
    return summary;
  });
}

export function startScheduler() {
  if (!zohoSignConfig.syncEnabled || schedulerTimer) return;
  const tick = () => runSyncCycle().catch((err) => logger.error({ err }, 'Zoho Sign sync cycle failed'));
  schedulerTimer = setInterval(tick, zohoSignConfig.syncIntervalSeconds * 1000);
  schedulerTimer.unref();
  setTimeout(tick, 15_000).unref();
  logger.info({ intervalSeconds: zohoSignConfig.syncIntervalSeconds }, 'Zoho Sign status sync scheduler started');
}

export function stopScheduler() {
  clearInterval(schedulerTimer);
  schedulerTimer = null;
  for (const t of pendingTimers.values()) clearTimeout(t);
  pendingTimers.clear();
}

/** Test helper: resolves once no debounced or in-flight syncs remain. */
export async function waitForIdle(timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (pendingTimers.size || inFlightSyncs.size) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for Zoho syncs to finish');
    await Promise.allSettled([...inFlightSyncs.values()]);
    await new Promise((r) => setTimeout(r, 20));
  }
}
