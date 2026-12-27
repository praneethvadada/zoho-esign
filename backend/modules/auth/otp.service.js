/** Passwordless sign-in: a six-digit code sent to the registered email address. */
import crypto from 'node:crypto';
import { config } from '../../config/index.js';
import { query } from '../../db/pool.js';
import * as User from '../../models/User.js';
import { audit } from '../../services/audit.service.js';
import { safeEqual } from '../../services/crypto.service.js';
import { sendTemplate } from '../../services/email.service.js';
import { tooManyRequests, unauthorized } from '../../utils/errors.js';
import { insert } from '../../utils/sql.js';

export const OTP = Object.freeze({ minutes: 10, maxAttempts: 5, resendSeconds: 60, maxPerHour: 6, lockAfterFailures: 15 });

const hashCode = (userId, code) => crypto.createHmac('sha256', config.auth.jwtSecret).update(`otp:${userId}:${code}`).digest('hex');

async function failuresInLastHour(userId) {
  const [row] = await query('SELECT COALESCE(SUM(attempts), 0) AS n FROM otp_verifications WHERE user_id = ? AND consumed_at IS NULL AND created_at > UTC_TIMESTAMP() - INTERVAL 1 HOUR', [userId]);
  return Number(row.n);
}

/** Does the same visible thing for every address, so it never reveals who has an account. */
export async function requestCode(email, ip) {
  const user = await User.findByEmail(email);
  if (!user?.is_active) return;
  const [recent] = await query(
    'SELECT COUNT(*) AS n, COALESCE(MAX(created_at) > UTC_TIMESTAMP() - INTERVAL ? SECOND, 0) AS too_soon FROM otp_verifications WHERE user_id = ? AND created_at > UTC_TIMESTAMP() - INTERVAL 1 HOUR',
    [OTP.resendSeconds, user.id],
  );
  if (Number(recent.too_soon) || Number(recent.n) >= OTP.maxPerHour || (await failuresInLastHour(user.id)) >= OTP.lockAfterFailures) return;
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await query('UPDATE otp_verifications SET expires_at = UTC_TIMESTAMP() WHERE user_id = ? AND consumed_at IS NULL', [user.id]);
  await insert('otp_verifications', { user_id: user.id, code_hash: hashCode(user.id, code), expires_at: new Date(Date.now() + OTP.minutes * 60_000), ip_address: ip });
  await sendTemplate('otp', { to: user.email, vars: { name: user.name, code, minutes: OTP.minutes }, retry: false });
}

/** @returns the user, or throws 401/429 */
export async function verifyCode(email, code, req) {
  const wrong = unauthorized('That code is not correct or has expired');
  const user = await User.findByEmail(email);
  if (!user?.is_active) throw wrong;
  if ((await failuresInLastHour(user.id)) >= OTP.lockAfterFailures) {
    throw tooManyRequests('Too many wrong codes. Try again in an hour, or ask HR for help.');
  }
  const [row] = await query('SELECT id, code_hash FROM otp_verifications WHERE user_id = ? AND consumed_at IS NULL AND expires_at > UTC_TIMESTAMP() ORDER BY id DESC LIMIT 1', [user.id]);
  if (!row) throw wrong;
  // Count the attempt before comparing, so parallel guesses cannot exceed the limit.
  const counted = await query('UPDATE otp_verifications SET attempts = attempts + 1 WHERE id = ? AND attempts < ? AND consumed_at IS NULL', [row.id, OTP.maxAttempts]);
  if (!counted.affectedRows) throw wrong;
  if (!safeEqual(row.code_hash, hashCode(user.id, code))) {
    await audit({ ip: req.ip }, { action: 'login.failed', entity: 'user', id: user.id });
    throw wrong;
  }
  const used = await query('UPDATE otp_verifications SET consumed_at = UTC_TIMESTAMP() WHERE id = ? AND consumed_at IS NULL', [row.id]);
  if (!used.affectedRows) throw wrong;
  return user;
}
