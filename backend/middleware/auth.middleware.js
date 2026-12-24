/**
 * Authentication and authorisation.
 *
 * This is the single integration seam with the host application's auth. The
 * rest of the app only relies on `req.user = { id, name, email, role }` and on
 * `authorize(permission)`. To adopt an existing auth system, replace
 * `authenticate` with one that populates req.user from that system.
 */
import jwt from 'jsonwebtoken';
import { config } from '../config/index.js';
import { hasPermission } from '../config/permissions.js';
import * as User from '../models/User.js';
import { forbidden, unauthorized } from '../utils/errors.js';

const ISSUER = 'zoho-esign';

export function issueSession(res, user) {
  const token = jwt.sign({ sub: String(user.id), role: user.role }, config.auth.jwtSecret, {
    expiresIn: `${config.auth.sessionTtlHours}h`,
    issuer: ISSUER,
    algorithm: 'HS256',
  });
  res.cookie(config.auth.cookieName, token, {
    httpOnly: true,
    secure: config.auth.cookieSecure,
    sameSite: 'lax',
    maxAge: config.auth.sessionTtlHours * 3600 * 1000,
    path: '/',
  });
}

export function clearSession(res) {
  res.clearCookie(config.auth.cookieName, { httpOnly: true, secure: config.auth.cookieSecure, sameSite: 'lax', path: '/' });
}

export async function authenticate(req, _res, next) {
  if (req.user) return next(); // already authenticated by an earlier router on the same path
  const token = req.cookies?.[config.auth.cookieName];
  if (!token) return next(unauthorized());
  let payload;
  try {
    payload = jwt.verify(token, config.auth.jwtSecret, { issuer: ISSUER, algorithms: ['HS256'] });
  } catch {
    return next(unauthorized('Your session has expired. Please sign in again.'));
  }
  // Re-read the user so deactivation and role changes take effect immediately.
  const user = await User.findById(payload.sub);
  if (!user || !user.is_active) return next(unauthorized());
  req.user = User.toPublic(user);
  return next();
}

/** Require a permission from config/permissions.js. Document ownership is checked separately. */
export function authorize(permission) {
  return (req, _res, next) => {
    if (!hasPermission(req.user, permission)) return next(forbidden());
    return next();
  };
}

/**
 * CSRF defence for cookie-authenticated, state-changing requests. Browsers
 * cannot add custom headers to cross-site form posts, and the session cookie
 * is SameSite=Lax, so requiring this header blocks cross-site forgery.
 */
export function requireCsrfHeader(req, _res, next) {
  const safe = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (safe || req.get('X-Requested-With') === 'XMLHttpRequest') return next();
  return next(forbidden('Missing X-Requested-With header'));
}
