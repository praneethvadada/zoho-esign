/**
 * Opening the signing screen, shared by the personal-link page (/sign) and
 * "My documents" for logged-in users.
 */
import * as Document from '../../models/Document.js';
import * as DocumentActivity from '../../models/DocumentActivity.js';
import * as DocumentSigner from '../../models/DocumentSigner.js';
import { AppError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import * as ZohoSign from '../zoho-sign/zohoSign.service.js';
import { syncDocument } from '../zoho-sign/zohoSign.sync.js';
import { signerState, signingHost } from './signingLinks.service.js';

/** Minimum gap between signer-triggered status refreshes of one document. */
const SIGNER_REFRESH_MIN_MS = 10_000;

/**
 * After a signer comes back from signing, pull the latest status so they (and
 * the sender) see it at once. Throttled per document. Returns true if it synced.
 */
export async function refreshAfterSigning(document) {
  const stale = !document.last_synced_at || Date.now() - new Date(document.last_synced_at).getTime() > SIGNER_REFRESH_MIN_MS;
  if (!stale || !Document.IN_FLIGHT_STATUSES.includes(document.document_status)) return false;
  await syncDocument(document.id, { source: 'signer' }).catch((err) => logger.warn({ err: err.message, documentId: document.id }, 'Signer-triggered refresh failed'));
  return true;
}

/**
 * A one-time signing URL for this signer, if it is their turn.
 * @param {{document:object, signers:object[], signer:object, actor:object, ip:string, fromAccount?:boolean}} args
 * @returns {Promise<{state:string, signUrl?:string}>} no signUrl when the state is not 'ready'
 */
export async function startSigningSession({ document, signers, signer, actor, ip, fromAccount = false }) {
  const state = signerState(document, signers, signer);
  if (state !== 'ready') return { state };
  let signUrl;
  try {
    signUrl = await ZohoSign.getEmbeddedSignUrl(document.zoho_request_id, signer.action_id, signingHost(), document.zoho_environment);
  } catch (err) {
    logger.warn({ documentId: document.id, signerId: signer.id, err: err.message, zohoCode: err.zohoCode }, 'Could not create an embedded signing URL');
    await DocumentActivity.log({
      documentId: document.id,
      type: 'signing_session_failed',
      description: `The signing page could not be opened for ${signer.recipient_name}: ${String(err.message).slice(0, 300)}`,
      actor,
      ip,
      metadata: { signer_id: Number(signer.id), zoho_code: err.zohoCode, http_status: err.httpStatus },
    });
    throw new AppError(502, 'SIGNING_UNAVAILABLE', 'The signing page could not be opened right now. Please try again in a minute.');
  }
  await DocumentSigner.markLinkOpened(signer.id);
  await DocumentActivity.log({
    documentId: document.id,
    type: 'signing_session_started',
    description: fromAccount
      ? `${signer.recipient_name} opened the signing page from their account on this website`
      : `${signer.recipient_name} opened the signing page on this website`,
    actor,
    ip,
    metadata: { signer_id: Number(signer.id), via: fromAccount ? 'account' : 'link' },
  });
  return { state, signUrl };
}

export function notReady(state) {
  return new AppError(409, 'NOT_READY', 'This document cannot be signed right now', [{ path: 'state', message: state }]);
}
