import nodemailer from 'nodemailer';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';

let transporter;

function getTransporter() {
  if (!config.smtp.host) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.password } : undefined,
    });
  }
  return transporter;
}

export function isEmailConfigured() {
  return Boolean(config.smtp.host);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** Send one test message and let errors through (used by `npm run email:test`). */
export async function sendTestEmail(to) {
  const t = getTransporter();
  if (!t) throw new Error('SMTP_HOST is not set');
  await t.verify();
  return t.sendMail({
    from: config.smtp.from,
    to,
    subject: 'Document Signing: test email',
    text: 'SMTP is working. Notifications from Document Signing (sent, signed, completed, declined, expired) will arrive like this.',
  });
}

/**
 * Send a plain notification email. Failures are logged, never thrown: an
 * email outage must not break signing workflows.
 * @param {string} [linkLabel] text of the button-style link (defaults to "Open in <app name>")
 * @param {string} [replyTo] e.g. the document owner, so a signer's reply reaches a person
 */
export async function sendEmail({ to, subject, text, link, linkLabel, replyTo }) {
  const t = getTransporter();
  if (!t) {
    logger.debug({ to, subject }, 'SMTP not configured; email skipped');
    return { sent: false, reason: 'not_configured' };
  }
  const label = linkLabel || `Open in ${config.appName}`;
  const html = `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>${
    link
      ? `<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;background:#3b4fd8;color:#fff;border-radius:6px;text-decoration:none">${escapeHtml(label)}</a></p>`
      : ''
  }`;
  try {
    await t.sendMail({ from: config.smtp.from, to, subject, text: link ? `${text}\n\n${label}: ${link}` : text, html, ...(replyTo ? { replyTo } : {}) });
    return { sent: true };
  } catch (err) {
    logger.error({ err, to, subject }, 'Failed to send notification email');
    return { sent: false, reason: 'error' };
  }
}
