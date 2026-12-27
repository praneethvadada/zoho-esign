import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../../config/index.js';
import { permissionsFor } from '../../config/permissions.js';
import { query } from '../../db/pool.js';
import { authenticate, clearSession, issueSession, readSession, revokeSessions } from '../../middleware/auth.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import * as User from '../../models/User.js';
import { audit } from '../../services/audit.service.js';
import { verifyPassword } from '../../services/crypto.service.js';
import { isEmailConfigured } from '../../services/email.service.js';
import { getSettings } from '../../services/settings.service.js';
import { serviceUnavailable, unauthorized } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { first } from '../../utils/sql.js';
import { teamIdsOf } from '../hr/access.js';
import { isFeatureOn, loadFeatures } from '../hr/features.js';
import { requestCode, verifyCode } from './otp.service.js';

export const authRouter = Router();

const limited = (limit, skipSuccessfulRequests) =>
  rateLimit({
    windowMs: 15 * 60_000,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests,
    message: { error: { code: 'TOO_MANY_REQUESTS', message: 'Too many sign-in attempts. Try again in 15 minutes.' } },
  });

const email = z.string().trim().toLowerCase().pipe(z.email());

// Used when the account does not exist or has no password, so response time does not reveal valid emails.
const DUMMY_HASH = 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(86) + '==';

/** Everything the browser needs to build the menu: permissions, features that are on for this person, and their team role. */
async function profile(user) {
  const [employee, features] = await Promise.all([
    first('SELECT id, employee_code, category_id, status, profile_completed_at, joining_date FROM employees WHERE user_id = ?', [user.id]),
    loadFeatures(),
  ]);
  const permissions = permissionsFor(user.role);
  const eligible = permissions.includes('hr:manage') ? undefined : employee;
  return {
    ...User.toPublic(user),
    permissions,
    app_name: config.appName,
    employee: employee && { id: Number(employee.id), code: employee.employee_code, status: employee.status, profile_complete: Boolean(employee.profile_completed_at), joining_date: employee.joining_date },
    is_supervisor: employee ? (await teamIdsOf(employee.id)).length > 0 : false,
    features: Object.keys(features).filter((key) => isFeatureOn(features, key, eligible)),
    /** Features on for the person's own records, and globally (for team work). */
    own_features: employee ? Object.keys(features).filter((key) => isFeatureOn(features, key, employee)) : [],
    global_features: Object.keys(features).filter((key) => isFeatureOn(features, key)),
  };
}

async function signIn(req, res, user, method) {
  await User.touchLogin(user.id);
  await issueSession(res, user, req);
  await audit({ user, ip: req.ip }, { action: 'login.succeeded', entity: 'user', id: user.id, after: { method } });
  res.json({ data: await profile(user) });
}

authRouter.post('/otp/request', limited(20, false), validate(z.object({ email })), async (req, res) => {
  if (!isEmailConfigured()) throw serviceUnavailable('Sign-in codes cannot be sent: email is not set up on the server');
  // Not awaited: waiting only for real accounts would reveal which emails are registered.
  requestCode(req.body.email, req.ip).catch((err) => logger.error({ err }, 'Could not send a sign-in code'));
  res.json({ ok: true, message: 'If that email has an account, a code is on its way.' });
});

authRouter.post('/otp/verify', limited(20, true), validate(z.object({ email, code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code') })), async (req, res) => {
  await signIn(req, res, await verifyCode(req.body.email, req.body.code, req), 'email code');
});

authRouter.post('/login', limited(10, true), validate(z.object({ email, password: z.string().min(1).max(200) })), async (req, res) => {
  const user = await User.findByEmail(req.body.email);
  const ok = await verifyPassword(req.body.password, user?.password_hash?.startsWith('scrypt$') ? user.password_hash : DUMMY_HASH);
  if (!user || !ok || !user.is_active) {
    if (user) await audit({ ip: req.ip }, { action: 'login.failed', entity: 'user', id: user.id });
    throw unauthorized('Incorrect email or password');
  }
  // With passwords switched off, administrators keep them as the way in if email stops working.
  if (user.role !== 'admin' && !(await getSettings('company')).password_login) throw unauthorized('Password sign-in is switched off. Use a code sent to your email.');
  await signIn(req, res, user, 'password');
});

/** Public: what the login page needs. */
authRouter.get('/app', async (_req, res) => {
  res.json({ data: { app_name: config.appName, code_login: isEmailConfigured(), password_login: true } });
});

authRouter.post('/logout', async (req, res) => {
  const session = readSession(req);
  if (session?.sid) await revokeSessions(session.sub, { onlySid: session.sid });
  clearSession(res);
  res.json({ ok: true });
});

/** Sign out everywhere, e.g. after losing a phone. */
authRouter.post('/logout-all', authenticate, async (req, res) => {
  await revokeSessions(req.user.id);
  await audit(req, { action: 'sessions.revoked', entity: 'user', id: req.user.id });
  clearSession(res);
  res.json({ ok: true });
});

authRouter.get('/sessions', authenticate, async (req, res) => {
  res.json({ data: await query('SELECT id, ip_address, user_agent, created_at, expires_at FROM user_sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > UTC_TIMESTAMP() ORDER BY id DESC', [req.user.id]) });
});

authRouter.get('/me', authenticate, async (req, res) => {
  res.json({ data: await profile(req.user) });
});
