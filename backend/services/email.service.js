/**
 * Central email service: every email the application sends goes through here,
 * from one sender address, and is recorded in email_logs. "accepted" means the
 * mail server took the message; it is not proof of delivery.
 */
import nodemailer from 'nodemailer';
import { config } from '../config/index.js';
import { query } from '../db/pool.js';
import { insert, updateRow } from '../utils/sql.js';
import { logger } from '../utils/logger.js';
import { decrypt, encrypt } from './crypto.service.js';
import * as storage from './storage.service.js';

const MAX_ATTEMPTS = 4;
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

/** Send one test message and let errors through (used by `npm run email:test` and the SMTP settings page). */
export async function sendTestEmail(to) {
  const t = getTransporter();
  if (!t) throw new Error('SMTP_HOST is not set');
  await t.verify();
  return t.sendMail({
    from: config.smtp.from,
    to,
    subject: `${config.appName}: test email`,
    text: `SMTP is working. Emails from ${config.appName} will arrive like this.`,
  });
}

async function deliver({ to, subject, text, link, linkLabel, replyTo, attachments = [] }) {
  const label = linkLabel || `Open in ${config.appName}`;
  const html = `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>${
    link
      ? `<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;background:#3b4fd8;color:#fff;border-radius:6px;text-decoration:none">${escapeHtml(label)}</a></p>`
      : ''
  }`;
  const files = await Promise.all(attachments.map(async (a) => ({ filename: a.filename, content: await storage.readBuffer(a.storageKey) })));
  await getTransporter().sendMail({
    from: config.smtp.from, to, subject, text: link ? `${text}\n\n${label}: ${link}` : text, html,
    ...(replyTo ? { replyTo } : {}), ...(files.length ? { attachments: files } : {}),
  });
}

async function record(row) {
  try {
    await insert('email_logs', row);
  } catch (err) {
    logger.error({ err: err.message }, 'Could not write the email log');
  }
}

/**
 * Send an email. Failures are logged, never thrown: an email outage must not
 * break a workflow.
 * @param {string} [message.linkLabel] text of the button-style link (defaults to "Open in <app name>")
 * @param {string} [message.replyTo] e.g. the document owner, so a signer's reply reaches a person
 * @param {{filename:string, storageKey:string}[]} [message.attachments] stored files
 * @param {boolean} [message.retry] retry later if the server refuses (not for codes and signing links)
 */
export async function sendEmail({ templateKey = null, employeeId = null, documentId = null, retry = false, ...message }) {
  const base = { recipient: message.to, sender: config.smtp.from, subject: String(message.subject).slice(0, 255), template_key: templateKey, employee_id: employeeId, document_id: documentId };
  if (!getTransporter()) {
    logger.debug({ templateKey }, 'SMTP not configured; email skipped');
    await record({ ...base, status: 'skipped', failure_reason: 'Email (SMTP) is not set up' });
    return { sent: false, reason: 'not_configured' };
  }
  try {
    await deliver(message);
    await record({ ...base, status: 'accepted' });
    return { sent: true };
  } catch (err) {
    logger.error({ err: err.message, templateKey }, 'Failed to send email');
    await record({
      ...base, status: 'failed', failure_reason: String(err.message).slice(0, 500),
      ...(retry ? { next_retry_at: new Date(Date.now() + 5 * 60_000), payload_encrypted: encrypt(JSON.stringify(message)) } : {}),
    });
    return { sent: false, reason: 'error' };
  }
}

/** Scheduler: try failed emails again, with growing gaps. */
export async function retryFailedEmails(limit = 20) {
  if (!getTransporter()) return 0;
  const due = await query('SELECT * FROM email_logs WHERE next_retry_at <= UTC_TIMESTAMP() ORDER BY next_retry_at LIMIT ?', [limit]);
  let sent = 0;
  for (const row of due) {
    const attempts = row.attempts + 1;
    try {
      await deliver(JSON.parse(decrypt(row.payload_encrypted)));
      await updateRow('email_logs', row.id, { status: 'accepted', attempts, next_retry_at: null, payload_encrypted: null, failure_reason: null });
      sent++;
    } catch (err) {
      const more = attempts < MAX_ATTEMPTS;
      await updateRow('email_logs', row.id, {
        attempts, failure_reason: String(err.message).slice(0, 500),
        next_retry_at: more ? new Date(Date.now() + 5 * 60_000 * 4 ** (attempts - 1)) : null, payload_encrypted: more ? undefined : null,
      });
    }
  }
  return sent;
}

/** Replace {{name}} placeholders. Unknown ones become empty rather than reaching a recipient. */
export function fill(text, vars) {
  return String(text).replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, key) => String(vars[key] ?? '')).replace(/\n{3,}/g, '\n\n').trim();
}

export async function renderTemplate(key, vars) {
  const [row] = await query('SELECT subject, body FROM email_templates WHERE template_key = ?', [key]);
  if (!row) throw new Error(`Email template "${key}" does not exist`);
  const all = { app_name: config.appName, ...vars };
  return { subject: fill(row.subject, all).replace(/\s+/g, ' '), text: fill(row.body, all) };
}

/** Send using a template HR can edit. */
export async function sendTemplate(key, { to, vars = {}, retry = true, ...rest }) {
  try {
    return await sendEmail({ to, ...(await renderTemplate(key, vars)), templateKey: key, retry, ...rest });
  } catch (err) {
    logger.error({ err: err.message, key }, 'Could not prepare an email');
    return { sent: false, reason: 'error' };
  }
}
