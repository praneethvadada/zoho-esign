/**
 * Check the SMTP settings in .env by sending one email.
 *   npm run email:test -- you@example.com
 */
import { config } from '../config/index.js';
import { sendTestEmail } from '../services/email.service.js';

const to = process.argv[2];
if (!to) {
  console.error('Usage: npm run email:test -- you@example.com');
  process.exit(1);
}
if (!config.smtp.host) {
  console.error('SMTP_HOST is empty in .env, so the app sends no emails. Fill in the SMTP_* settings first.');
  process.exit(1);
}

const { host, port, secure, user, from } = config.smtp;
console.log(`Sending a test email to ${to} via ${host}:${port} (SMTP_SECURE=${secure}), login ${user || '(none)'}, from "${from}"`);

/** nodemailer reports most transport failures as ESOCKET, so match on the message too. */
function hintFor(err) {
  const msg = String(err.message);
  if (err.code === 'EAUTH') return 'Wrong SMTP_USER or SMTP_PASSWORD. Gmail and most providers need an app password, not your normal password.';
  if (/ENOTFOUND|EAI_AGAIN/.test(msg)) return 'SMTP_HOST was not found. Check the spelling.';
  if (/ECONNREFUSED|EHOSTUNREACH|ECONNRESET/.test(msg)) return 'Could not reach the mail server. Check SMTP_HOST and SMTP_PORT.';
  if (err.code === 'ETIMEDOUT' || /ETIMEDOUT|timed? ?out/i.test(msg)) return 'Timed out. Check SMTP_HOST and SMTP_PORT, or a firewall blocking outgoing mail.';
  if (/wrong version number|ssl|tls/i.test(msg)) return 'TLS mismatch. Port 465 needs SMTP_SECURE=true; port 587 needs SMTP_SECURE=false.';
  if (err.code === 'EENVELOPE' || /sender|relay|not allowed/i.test(msg)) return 'The server refused the sender or recipient. SMTP_FROM must be an address your SMTP_USER may send as.';
  return null;
}

try {
  const info = await sendTestEmail(to);
  console.log(`Sent. The mail server answered: ${info.response}`);
} catch (err) {
  console.error(`Failed: ${String(err.message).trim().split('\n')[0]}`);
  const hint = hintFor(err);
  if (hint) console.error(`Hint: ${hint}`);
  process.exit(1);
}
