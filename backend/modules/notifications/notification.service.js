/**
 * One entry point for user-facing notifications: an in-app record plus an
 * email (when SMTP is configured); these go to the document owner. Signing
 * recipients get their emails from Zoho Sign, except signers on this website,
 * who are told by modules/signing/signingLinks.service.js (in their account
 * here, if they have one, and by email).
 */
import { config } from '../../config/index.js';
import * as Notification from '../../models/Notification.js';
import * as User from '../../models/User.js';
import { sendEmail } from '../../services/email.service.js';
import { logger } from '../../utils/logger.js';

export const NOTIFICATION_TYPES = Object.freeze({
  DOCUMENT_SENT: 'document_sent',
  SIGNING_PENDING: 'signing_pending',
  RECIPIENT_SIGNED: 'recipient_signed',
  DOCUMENT_COMPLETED: 'document_completed',
  DOCUMENT_DECLINED: 'document_declined',
  DOCUMENT_EXPIRED: 'document_expired',
  DOCUMENT_RECALLED: 'document_recalled',
  SEND_FAILED: 'send_failed',
  /** To a signer with an account: it is their turn to sign (links to My documents, not the document). */
  SIGNATURE_REQUESTED: 'signature_requested',
});

/**
 * Never throws: a notification failure must not roll back or break a
 * signing workflow step that has already happened at Zoho.
 * @param {{id:number, document_name:string, created_by:number}} document
 */
export async function notifyOwner(document, { type, title, message }) {
  try {
    await Notification.create({ userId: document.created_by, documentId: document.id, type, title, message });
    const owner = await User.findById(document.created_by);
    if (owner?.is_active) {
      await sendEmail({
        to: owner.email,
        subject: title,
        text: message,
        link: `${config.frontendUrl}/documents/${document.id}`,
        templateKey: type,
        documentId: Number(document.id),
      });
    }
  } catch (err) {
    logger.error({ err, documentId: document.id, type }, 'Failed to create notification');
  }
}
