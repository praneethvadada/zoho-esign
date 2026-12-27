/**
 * Signing on this website (Zoho embedded signing).
 *
 * Zoho sends no emails to embedded signers, so this module tells them when it
 * is their turn, plus reminders:
 * - A signer with an account on this platform gets an in-app notification and
 *   an email that asks them to log in; they sign from "My documents". Their
 *   email carries no link that works without logging in.
 * - Anyone else gets a personal link to /sign#<token> on this site.
 * The token is random (256 bits); lookups use its SHA-256 hash, and the token
 * is kept encrypted so the same link can be re-sent (or copied by the sender
 * for a signer who cannot log in). It travels in the URL fragment, which
 * browsers never send to the server, so it does not appear in access logs.
 */
import { config } from '../../config/index.js';
import * as Document from '../../models/Document.js';
import * as DocumentActivity from '../../models/DocumentActivity.js';
import * as DocumentSigner from '../../models/DocumentSigner.js';
import * as Notification from '../../models/Notification.js';
import * as User from '../../models/User.js';
import { decrypt, encrypt, randomToken, sha256 } from '../../services/crypto.service.js';
import { isEmailConfigured, renderTemplate, sendEmail } from '../../services/email.service.js';
import { conflict, notFound } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { NOTIFICATION_TYPES, notifyOwner } from '../notifications/notification.service.js';
import { isSignerDone, nextSigners } from '../zoho-sign/zohoSign.constants.js';

export const SIGNING_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function hashSigningToken(token) {
  return sha256(String(token));
}

/** A new personal link token for one signer. */
export function newSigningToken() {
  const token = randomToken(32);
  return { token, tokenHash: hashSigningToken(token), tokenEncrypted: encrypt(token) };
}

export function signingLinkFor(token) {
  return `${config.frontendUrl}/sign#${token}`;
}

/** Page where a logged-in user signs (after logging in, if needed). */
export function myDocumentsLink(signerId) {
  return `${config.frontendUrl}/my-documents?open=${Number(signerId)}`;
}

/** Origin of the page that hosts the signing frame (Zoho's "host" parameter). */
export function signingHost() {
  return new URL(config.frontendUrl).origin;
}

/** Where Zoho sends an embedded signer when they finish, decline or postpone. */
export function redirectPages() {
  const page = (result) => `${config.frontendUrl}/sign/complete?result=${result}`;
  return { sign_success: page('signed'), sign_completed: page('completed'), sign_declined: page('declined'), sign_later: page('later') };
}

/**
 * Without email, only signers with an account here can find out it is their
 * turn (in-app notification + "My documents"); anyone else would never get a link.
 */
export async function embeddedSigningProblems({ enabled, signers }) {
  const signing = enabled ? signers.filter((s) => s.action_type === 'SIGN') : [];
  if (!signing.length || isEmailConfigured()) return [];
  const accounts = await User.activeEmails(signing.map((s) => s.recipient_email));
  const unreachable = signing.filter((s) => !accounts.has(s.recipient_email.toLowerCase()));
  if (!unreachable.length) return [];
  return [
    {
      path: 'signers',
      message: `Email (SMTP) is not set up on the server, and ${unreachable.map((s) => s.recipient_email).join(', ')} ${
        unreachable.length === 1 ? 'has' : 'have'
      } no account here, so they would never receive their signing link. Set up email, or add them on the People page.`,
    },
  ];
}

/** Is it this embedded signer's turn, and still possible to sign? */
export function isSignersTurn(document, signers, signer) {
  if (!Document.IN_FLIGHT_STATUSES.includes(document.document_status)) return false;
  if (!signer.is_embedded || signer.action_type !== 'SIGN') return false;
  return nextSigners(document, signers).some((s) => Number(s.id) === Number(signer.id));
}

/**
 * What the signer sees: ready, waiting, signed, completed, declined, expired,
 * recalled or unavailable. In "My documents", a recipient who acts through the
 * signing service's own email (approvers, viewers, documents not signed on
 * this website) and still has to act is "by_email".
 */
export function recipientState(document, signers, signer) {
  const state = signerState(document, signers, signer);
  if (!signer.is_embedded && (state === 'waiting' || state === 'ready')) return 'by_email';
  return state;
}

/** What the signer sees on the public page. */
export function signerState(document, signers, signer) {
  if (signer.action_status === 'DECLINED') return 'declined';
  if (isSignerDone(signer)) return document.document_status === 'completed' ? 'completed' : 'signed';
  switch (document.document_status) {
    case 'completed':
      return 'completed';
    case 'declined':
    case 'expired':
    case 'recalled':
      return document.document_status;
    case 'awaiting_signature':
    case 'partially_signed':
      return isSignersTurn(document, signers, signer) ? 'ready' : 'waiting';
    default:
      return 'unavailable';
  }
}

/** The wording is a template HR can edit (Settings › Email templates). */
async function inviteText(document, signer, { reminder, inApp }) {
  const details = [];
  if (document.email_message) details.push(document.email_message);
  if (signer.private_notes) details.push(`Note for you: ${signer.private_notes}`);
  if (signer.signing_method === 'AADHAAR') {
    details.push('You will sign with Aadhaar eSign: keep the mobile number linked to your Aadhaar handy for the OTP.');
  }
  if (document.expires_at) {
    details.push(`Please sign before ${new Date(document.expires_at).toLocaleDateString('en-IN', { dateStyle: 'medium' })}.`);
  }
  const { text } = await renderTemplate(reminder ? 'signing_reminder' : 'signing_request', {
    recipient_name: signer.recipient_name,
    sender_name: document.created_by_name || 'The sender',
    document_name: document.document_name,
    details: details.join('\n\n'),
    instructions: inApp
      ? `Log in to ${config.appName} and open My documents to review and sign.`
      : 'Use the button below to review and sign. This link is personal to you: please do not forward it.',
  });
  return text;
}

/**
 * Tell one signer it is their turn (or remind them): in their account if they
 * have one here, and by email. `sent` is true if either reached them.
 */
async function deliverInvite(document, signer, { reminder = false } = {}) {
  const account = await User.findByEmail(signer.recipient_email);
  const inApp = Boolean(account?.is_active);
  let notified = false;
  if (inApp) {
    try {
      await Notification.create({
        userId: account.id,
        documentId: document.id,
        type: NOTIFICATION_TYPES.SIGNATURE_REQUESTED,
        title: `${reminder ? 'Reminder: please sign' : 'Please sign'} "${document.document_name}"`,
        message: `${document.created_by_name || 'Someone'} has asked you to sign "${document.document_name}". Open My documents to review and sign.`,
      });
      notified = true;
    } catch (err) {
      logger.error({ err, documentId: document.id, signerId: signer.id }, 'Could not create the in-app signing notification');
    }
  }
  const subjectBase = document.email_subject || `Please sign "${document.document_name}"`;
  const email = await sendEmail({
    to: signer.recipient_email,
    subject: reminder ? `Reminder: ${subjectBase}` : subjectBase,
    templateKey: reminder ? 'signing_reminder' : 'signing_request',
    documentId: Number(document.id),
    text: await inviteText(document, signer, { reminder, inApp }),
    link: inApp ? myDocumentsLink(signer.id) : signingLinkFor(decrypt(signer.signing_token_encrypted)),
    linkLabel: inApp ? 'Log in to sign' : 'Review and sign',
    replyTo: document.created_by_email || undefined,
  });
  return { sent: email.sent || notified, emailed: email.sent, inApp: notified, reason: email.reason };
}

function channels(result) {
  if (result.inApp && result.emailed) return 'in their account and by email';
  return result.inApp ? 'in their account' : 'by email';
}

async function logInviteResult(document, signer, result, { type, actor = { type: 'system' }, ip = null }) {
  const ok = result.sent;
  const what = type === 'signer_reminded' ? 'Signing reminder' : 'Signing request';
  await DocumentActivity.log({
    documentId: document.id,
    type: ok ? type : 'signer_invite_failed',
    description: ok
      ? `${what} sent to ${signer.recipient_name} <${signer.recipient_email}> ${channels(result)}`
      : `Could not email the signing link to ${signer.recipient_name} <${signer.recipient_email}>`,
    actor,
    ip,
    metadata: { signer_id: Number(signer.id), in_app: result.inApp, emailed: result.emailed, ...(ok ? {} : { reason: result.reason }) },
  });
  if (!ok) {
    await notifyOwner(document, {
      type: NOTIFICATION_TYPES.SEND_FAILED,
      title: `Signing link not delivered to ${signer.recipient_name}`,
      message: `The signing link for "${document.document_name}" could not be emailed to ${signer.recipient_email}. Open the document to resend it or copy the link and share it yourself.`,
    });
  }
}

/**
 * Email the signing link to every embedded signer whose turn it is and who
 * has not been invited yet. Safe to call repeatedly (after send, after each
 * status sync): the first-invite claim is atomic.
 */
export async function inviteDueSigners(documentId) {
  const document = await Document.findById(documentId);
  if (!document || document.signing_mode !== 'embedded' || !Document.IN_FLIGHT_STATUSES.includes(document.document_status)) return 0;
  const signers = await DocumentSigner.listByDocument(documentId);
  let sent = 0;
  for (const signer of signers) {
    if (signer.invited_at || !signer.signing_token_encrypted || !isSignersTurn(document, signers, signer)) continue;
    if (!(await DocumentSigner.claimFirstInvite(signer.id))) continue;
    const result = await deliverInvite(document, signer);
    await logInviteResult(document, signer, result, { type: 'signer_invited' });
    if (result.sent) sent++;
  }
  return sent;
}

async function loadEmbeddedSigner(document, signerId) {
  const signers = await DocumentSigner.listByDocument(document.id);
  const signer = signers.find((s) => Number(s.id) === Number(signerId));
  if (!signer) throw notFound('Recipient not found');
  if (document.signing_mode !== 'embedded' || !signer.is_embedded || !signer.signing_token_encrypted) {
    throw conflict('This recipient signs through the email sent by the signing service, not through a link from this website');
  }
  return { signer, signers };
}

/** Sender action: email the link again (also used for "Send reminder"). */
export async function resendInvite({ document, signerId, user, ip }) {
  const { signer, signers } = await loadEmbeddedSigner(document, signerId);
  if (!isSignersTurn(document, signers, signer)) {
    throw conflict(isSignerDone(signer) ? `${signer.recipient_name} has already signed` : `It is not ${signer.recipient_name}'s turn to sign yet`);
  }
  const fresh = await Document.findById(document.id);
  const result = await deliverInvite(fresh, signer, { reminder: Boolean(signer.invited_at) });
  if (result.sent) await DocumentSigner.markReinvited(signer.id);
  await logInviteResult(fresh, signer, result, { type: 'signer_invite_resent', actor: { id: user.id }, ip });
  if (!result.sent) throw conflict('The email could not be sent. Check the SMTP settings, or copy the link and share it yourself.');
  return { sent: true };
}

/** Sender action: reveal the personal link so it can be shared another way. Audited. */
export async function revealSigningLink({ document, signerId, user, ip }) {
  const { signer } = await loadEmbeddedSigner(document, signerId);
  if (!Document.IN_FLIGHT_STATUSES.includes(document.document_status) || isSignerDone(signer)) {
    throw conflict('The signing link is only available while this recipient still needs to sign');
  }
  await DocumentActivity.log({
    documentId: document.id,
    type: 'signing_link_copied',
    description: `Signing link for ${signer.recipient_name} copied by the sender`,
    actor: { id: user.id },
    ip,
    metadata: { signer_id: Number(signer.id) },
  });
  return { url: signingLinkFor(decrypt(signer.signing_token_encrypted)) };
}

/** "Send reminder" on an embedded document: re-send the link to everyone whose turn it is. */
export async function remindEmbeddedSigners({ document, user, ip }) {
  if (document.signing_mode !== 'embedded') return 0;
  const signers = await DocumentSigner.listByDocument(document.id);
  let sent = 0;
  for (const signer of signers) {
    if (!signer.signing_token_encrypted || !isSignersTurn(document, signers, signer)) continue;
    const result = await deliverInvite(document, signer, { reminder: true });
    if (result.sent) {
      await DocumentSigner.markReinvited(signer.id);
      sent++;
    }
    await logInviteResult(document, signer, result, { type: 'signer_reminded', actor: { id: user.id }, ip });
  }
  return sent;
}

/** Scheduler: automatic reminders every reminder_period days (Zoho does not remind embedded signers). */
export async function sendDueReminders(limit = 50) {
  let sent = 0;
  for (const { signer_id: signerId, document_id: documentId } of await DocumentSigner.findDueEmbeddedReminders(Document.IN_FLIGHT_STATUSES, limit)) {
    try {
      const document = await Document.findById(documentId);
      const signers = await DocumentSigner.listByDocument(documentId);
      const signer = signers.find((s) => Number(s.id) === Number(signerId));
      if (!document || !signer || !isSignersTurn(document, signers, signer)) continue;
      const result = await deliverInvite(document, signer, { reminder: true });
      // Advance the clock even on failure so an SMTP outage does not retry every cycle.
      await DocumentSigner.markReinvited(signer.id);
      await logInviteResult(document, signer, result, { type: 'signer_reminded' });
      if (result.sent) sent++;
    } catch (err) {
      logger.error({ err, documentId, signerId }, 'Automatic signing reminder failed');
    }
  }
  return sent;
}

/** Create personal links for the embedded signers of a document being sent (inside the send transaction). */
export async function createSigningLinks(signers, conn) {
  for (const s of signers) {
    if (s.action_type !== 'SIGN') continue;
    const { tokenHash, tokenEncrypted } = newSigningToken();
    await DocumentSigner.setSigningLink(s.id, { tokenHash, tokenEncrypted }, conn);
  }
}
