/**
 * Signing workflow orchestration: send, remind, recall.
 */
import { zohoSignConfig } from '../../config/zohoSign.config.js';
import { withTransaction } from '../../db/pool.js';
import * as Document from '../../models/Document.js';
import * as DocumentActivity from '../../models/DocumentActivity.js';
import * as DocumentSignatureField from '../../models/DocumentSignatureField.js';
import * as DocumentSigner from '../../models/DocumentSigner.js';
import * as storage from '../../services/storage.service.js';
import { sha256 } from '../../services/crypto.service.js';
import { conflict, tooManyRequests, unprocessable, ZohoApiError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { NOTIFICATION_TYPES, notifyOwner } from '../notifications/notification.service.js';
import { trimRequestResponse } from './zohoSign.constants.js';
import { createSigningLinks, embeddedSigningProblems, inviteDueSigners, redirectPages, remindEmbeddedSigners } from '../signing/signingLinks.service.js';
import * as ZohoAuth from './zohoSign.auth.js';
import * as ZohoSign from './zohoSign.service.js';
import { featureOff, featureOn } from '../hr/features.js';
import { signingChanged } from '../signing/signingEvents.js';
import { pendingNotification, recoverStuckSending, syncDocument } from './zohoSign.sync.js';
import { expirationDaysFromDate, validateReadyToSend } from './zohoSign.validation.js';

/** Match Zoho's returned actions to our signer rows without assuming array order. */
function mapActionsToSigners(actions, signers) {
  const mapping = new Map();
  const remaining = [...(actions ?? [])];
  for (const signer of signers) {
    const idx = remaining.findIndex(
      (a) => String(a.recipient_email ?? '').toLowerCase() === signer.recipient_email && a.action_type === signer.action_type,
    );
    if (idx === -1) {
      throw new ZohoApiError({ message: `Zoho did not return an action for ${signer.recipient_email} (${signer.action_type})`, operation: 'requests.create' });
    }
    mapping.set(Number(signer.id), String(remaining[idx].action_id));
    remaining.splice(idx, 1);
  }
  return mapping;
}

/**
 * What became of an earlier attempt: 'draft' (never submitted), 'live' (submitted
 * or finished) or 'gone'. If Zoho cannot tell us, the error stops the send:
 * guessing could put two requests in front of the same people.
 */
async function previousRequest(document) {
  let details;
  try {
    details = await ZohoSign.getRequest(document.zoho_request_id, document.zoho_environment);
  } catch (err) {
    if (err instanceof ZohoApiError && err.httpStatus >= 400 && err.httpStatus < 500 && ![401, 403, 408, 429].includes(err.httpStatus)) return 'gone';
    throw err;
  }
  const status = String(details.request_status ?? '').toLowerCase();
  if (status === 'draft') return 'draft';
  return ['recalled', 'declined', 'rejected', 'expired'].includes(status) ? 'gone' : 'live';
}

/**
 * Send a draft for signature.
 *  1. validate  2. lock (draft|failed → sending)  3. create request with file + recipients
 *  4. persist request/action ids  5. submit with fields  6. record result
 */
export async function sendForSignature({ documentId, settings, user, ip }) {
  if (!(await featureOn('zoho_sign'))) throw featureOff('zoho_sign');
  const document = await Document.findById(documentId);
  const signers = await DocumentSigner.listByDocument(documentId);
  const fields = await DocumentSignatureField.listByDocument(documentId);

  if (!Document.EDITABLE_STATUSES.includes(document.document_status)) {
    throw conflict(`This document is ${document.document_status.replace(/_/g, ' ')} and cannot be sent again`);
  }
  const isSequential = settings.is_sequential ?? Boolean(document.is_sequential);
  const creds = await ZohoAuth.resolveCredentials().catch(() => null);
  const problems = validateReadyToSend({
    document,
    signers,
    fields,
    settings,
    dataCenter: creds?.dataCenter ?? zohoSignConfig.dataCenter,
    requireAadhaar: zohoSignConfig.requireAadhaar,
  });
  const embedded = zohoSignConfig.embeddedSigning && signers.some((s) => s.action_type === 'SIGN');
  problems.push(...(await embeddedSigningProblems({ enabled: embedded, signers })));
  if (problems.length) throw unprocessable('The document is not ready to send', problems);

  // The file must be exactly what was uploaded.
  const fileBuffer = await storage.readBuffer(document.original_file_path);
  if (sha256(fileBuffer) !== document.original_file_sha256) {
    throw conflict('The stored file failed its integrity check. Upload the document again.');
  }

  const expirationDays = expirationDaysFromDate(settings.expiration_date);
  const aadhaarNames = signers.filter((s) => s.action_type === 'SIGN' && s.signing_method === 'AADHAAR').map((s) => s.recipient_name);
  // Atomic transition guards against double clicks and concurrent sends.
  const locked = await Document.update(
    documentId,
    {
      document_status: 'sending',
      is_sequential: isSequential ? 1 : 0,
      signing_mode: embedded ? 'embedded' : 'email',
      email_subject: settings.email_subject,
      email_message: settings.email_message ?? null,
      expiration_days: expirationDays,
      email_reminders: settings.email_reminders ? 1 : 0,
      reminder_period: settings.email_reminders ? settings.reminder_period : null,
      last_error: null,
    },
    undefined,
    { whereStatusIn: Document.EDITABLE_STATUSES },
  );
  if (!locked) throw conflict('This document is already being sent');

  await DocumentActivity.log({ documentId, type: 'send_started', description: 'Sending to Zoho Sign started', actor: { id: user.id }, ip });

  let requestId = null;
  try {
    // The previous attempt may have reached Zoho even though we never saw the answer (e.g. a timeout).
    if (document.zoho_request_id) {
      const earlier = await previousRequest(document);
      if (earlier === 'live') {
        // Sending again would give the recipients two requests, so carry on with the one they have.
        await recoverStuckSending(documentId);
        const adopted = await Document.findById(documentId);
        if (adopted.document_status === 'sending') throw new ZohoApiError({ message: 'Zoho Sign already has this document, but its status could not be read. Try again in a few minutes.', operation: 'requests.get' });
        return adopted;
      }
      if (earlier === 'draft') {
        // Outdated recipients and fields: discard it.
        await ZohoSign.deleteRequest(document.zoho_request_id, { environment: document.zoho_environment }).catch((err) =>
          logger.warn({ documentId, err: err.message }, 'Could not delete the stale Zoho draft; continuing'),
        );
      }
      await Document.update(documentId, { zoho_request_id: null, zoho_document_id: null });
      await DocumentSigner.clearZohoActions(documentId);
    }

    const created = await ZohoSign.createRequest({
      requestName: settings.email_subject,
      notes: settings.email_message,
      isSequential,
      expirationDays,
      emailReminders: settings.email_reminders,
      reminderPeriod: settings.reminder_period,
      signers,
      file: { buffer: fileBuffer, mimeType: document.original_mime_type, name: document.original_file_name },
      embedded,
      redirectPages: embedded ? redirectPages() : undefined,
    });
    requestId = String(created.request_id);
    const zohoDocumentId = String(created.document_ids?.[0]?.document_id ?? '');
    if (!zohoDocumentId) throw new ZohoApiError({ message: 'Create response has no document_id', operation: 'requests.create' });
    const actionMap = mapActionsToSigners(created.actions, signers);

    // Persist ids immediately so a crash after this point can be recovered (see recoverStuckSending).
    await withTransaction(async (conn) => {
      await Document.update(documentId, { zoho_request_id: requestId, zoho_document_id: zohoDocumentId, zoho_request_status: created.request_status ?? 'draft', zoho_environment: zohoSignConfig.environment }, conn);
      for (const [signerId, actionId] of actionMap) await DocumentSigner.setZohoAction(signerId, actionId, conn);
      if (embedded) await createSigningLinks(signers, conn);
    });

    const submitted = await ZohoSign.submitRequest(requestId, {
      documentId: zohoDocumentId,
      actions: signers.map((s) => ({
        actionId: actionMap.get(Number(s.id)),
        actionType: s.action_type,
        fields: fields.filter((f) => Number(f.signer_id) === Number(s.id)),
      })),
    });

    await withTransaction(async (conn) => {
      await Document.update(
        documentId,
        {
          document_status: 'awaiting_signature',
          zoho_request_status: submitted.request_status ?? 'inprogress',
          zoho_environment: zohoSignConfig.environment,
          zoho_last_response: trimRequestResponse({ ...created, ...submitted }),
          sent_at: new Date(),
          expires_at: expirationDays ? new Date(Date.now() + expirationDays * 86_400_000) : null,
          next_sync_at: new Date(Date.now() + zohoSignConfig.syncIntervalSeconds * 1000),
          last_error: null,
        },
        conn,
      );
      await DocumentActivity.log(
        {
          documentId,
          type: 'sent',
          description:
            `Sent for signature to ${signers.length} recipient(s) via Zoho Sign (${zohoSignConfig.environment})` +
            (aadhaarNames.length ? `. Aadhaar eSign required for: ${aadhaarNames.join(', ')}` : '') +
            (embedded ? '. Signers sign on this website; their links are emailed from this app' : ''),
          actor: { id: user.id },
          ip,
          metadata: { zoho_request_id: requestId, environment: zohoSignConfig.environment, is_sequential: isSequential, aadhaar_signers: aadhaarNames.length, signing_mode: embedded ? 'embedded' : 'email' },
        },
        conn,
      );
    });
  } catch (err) {
    const message = err instanceof ZohoApiError ? `Zoho Sign: ${err.message}` : 'Unexpected error while sending';
    await Document.update(documentId, { document_status: 'failed', last_error: message.slice(0, 2000) });
    await DocumentActivity.log({
      documentId,
      type: 'send_failed',
      description: `Sending failed. ${message}`,
      actor: { id: user.id },
      ip,
      metadata: { operation: err.operation, zoho_code: err.zohoCode, http_status: err.httpStatus, zoho_request_id: requestId },
    });
    await notifyOwner(document, { type: NOTIFICATION_TYPES.SEND_FAILED, title: `Could not send "${document.document_name}"`, message });
    throw err;
  }

  const fresh = await Document.findById(documentId);
  const freshSigners = await DocumentSigner.listByDocument(documentId);
  await notifyOwner(fresh, {
    type: NOTIFICATION_TYPES.DOCUMENT_SENT,
    title: `"${fresh.document_name}" was sent for signature`,
    message: `"${fresh.document_name}" was sent to ${freshSigners.map((s) => s.recipient_name).join(', ')}.`,
  });
  const pending = pendingNotification(fresh, freshSigners);
  if (pending) await notifyOwner(fresh, pending);
  if (embedded) await inviteDueSigners(documentId).catch((err) => logger.error({ err, documentId }, 'Could not email signing links'));
  return fresh;
}

export async function remind({ documentId, user, ip }) {
  const document = await Document.findById(documentId);
  if (!Document.IN_FLIGHT_STATUSES.includes(document.document_status)) {
    throw conflict('Reminders can only be sent while a document is awaiting signatures');
  }
  const cooldownMs = zohoSignConfig.remindCooldownMinutes * 60_000;
  if (cooldownMs > 0 && document.last_reminded_at && Date.now() - new Date(document.last_reminded_at).getTime() < cooldownMs) {
    const minutes = Math.ceil((cooldownMs - (Date.now() - new Date(document.last_reminded_at).getTime())) / 60_000);
    throw tooManyRequests(`A reminder was sent recently. Try again in ${minutes} minute(s).`);
  }
  const signers = await DocumentSigner.listByDocument(documentId);
  const zohoEmailsSomeone =
    document.signing_mode !== 'embedded' || signers.some((s) => !s.is_embedded && s.action_type !== 'VIEW' && !['SIGNED', 'APPROVED', 'DECLINED'].includes(s.action_status));
  if (zohoEmailsSomeone) await ZohoSign.remindRecipients(document.zoho_request_id, document.zoho_environment);
  const linksSent = await remindEmbeddedSigners({ document, user, ip });
  await Document.update(documentId, { last_reminded_at: new Date() });
  await DocumentActivity.log({
    documentId,
    type: 'reminded',
    description: 'Reminder sent to pending recipients',
    actor: { id: user.id },
    ip,
    metadata: { zoho_reminder: zohoEmailsSomeone, signing_links_emailed: linksSent },
  });
  return { ok: true };
}

export async function recall({ documentId, user, ip, reason }) {
  const document = await Document.findById(documentId);
  if (!Document.IN_FLIGHT_STATUSES.includes(document.document_status)) {
    throw conflict('Only documents awaiting signatures can be recalled');
  }
  try {
    await ZohoSign.recallRequest(document.zoho_request_id, document.zoho_environment);
  } catch (err) {
    // The request may have completed or been declined in the meantime: reconcile before reporting.
    await syncDocument(documentId, { source: 'recall' }).catch(() => {});
    throw err;
  }
  await withTransaction(async (conn) => {
    await Document.update(documentId, { document_status: 'recalled', zoho_request_status: 'recalled', next_sync_at: null }, conn, {
      whereStatusIn: Document.IN_FLIGHT_STATUSES,
    });
    await DocumentActivity.log(
      { documentId, type: 'recalled', description: `Signing request recalled${reason ? `: "${reason}"` : ''}`, actor: { id: user.id }, ip, metadata: reason ? { reason } : null },
      conn,
    );
  });
  await signingChanged(documentId, 'recalled');
  return Document.findById(documentId);
}
