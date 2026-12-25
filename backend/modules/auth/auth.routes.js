import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../../config/index.js';
import { permissionsFor } from '../../config/permissions.js';
import { authenticate, clearSession, issueSession } from '../../middleware/auth.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import * as User from '../../models/User.js';
import { verifyPassword } from '../../services/crypto.service.js';
import { unauthorized } from '../../utils/errors.js';

export const authRouter = Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { error: { code: 'TOO_MANY_REQUESTS', message: 'Too many sign-in attempts. Try again in 15 minutes.' } },
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string().min(1).max(200),
});

// Used when the account does not exist, so response time does not reveal valid emails.
const DUMMY_HASH = 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(86) + '==';

authRouter.post('/login', loginLimiter, validate(loginSchema), async (req, res) => {
  const user = await User.findByEmail(req.body.email);
  const ok = await verifyPassword(req.body.password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok || !user.is_active) throw unauthorized('Incorrect email or password');
  await User.touchLogin(user.id);
  issueSession(res, user);
  res.json({ data: { ...User.toPublic(user), permissions: permissionsFor(user.role), app_name: config.appName } });
});

/** Public: the platform name for the login page. */
authRouter.get('/app', (_req, res) => {
  res.json({ data: { app_name: config.appName } });
});

authRouter.post('/logout', (_req, res) => {
  clearSession(res);
  res.json({ ok: true });
});

authRouter.get('/me', authenticate, (req, res) => {
  res.json({ data: { ...req.user, permissions: permissionsFor(req.user.role), app_name: config.appName } });
});
