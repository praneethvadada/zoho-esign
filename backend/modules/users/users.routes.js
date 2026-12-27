/**
 * People: accounts on this platform.
 *
 * Administrators add people and set their role. An "employee" can only log in
 * to see and sign the documents sent to their email address. Senders can read
 * a directory (name + email of active people) to pick recipients.
 *
 * In a host platform with its own user management, replace this module and
 * keep users.email in step: signing in an account is matched on email.
 */
import { Router } from 'express';
import { z } from 'zod';
import { ASSIGNABLE_ROLES } from '../../config/permissions.js';
import { authenticate, authorize } from '../../middleware/auth.middleware.js';
import { idParam, validate } from '../../middleware/validate.middleware.js';
import * as User from '../../models/User.js';
import { hashPassword } from '../../services/crypto.service.js';
import { conflict, notFound } from '../../utils/errors.js';
import { audit } from '../../services/audit.service.js';
import { logger } from '../../utils/logger.js';

const password = z.string().min(10, 'Use at least 10 characters').max(200);
const name = z.string().trim().min(1, 'Enter a name').max(150);

const createSchema = z.object({
  name,
  email: z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address').max(255)),
  role: z.enum(ASSIGNABLE_ROLES),
  /** Optional: people can sign in with an emailed code instead. */
  password: password.optional(),
});

const updateSchema = z
  .object({ name: name.optional(), role: z.enum(ASSIGNABLE_ROLES).optional(), is_active: z.boolean().optional(), password: password.optional() })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');

export const usersRouter = Router();
usersRouter.use(authenticate);

usersRouter.get('/directory', authorize('documents:create'), async (_req, res) => {
  res.json({ data: await User.directory() });
});

usersRouter.get('/', authorize('users:manage'), async (_req, res) => {
  res.json({ data: await User.listAll() });
});

usersRouter.post('/', authorize('users:manage'), validate(createSchema), async (req, res) => {
  const { name: fullName, email, role } = req.body;
  if (await User.findByEmail(email)) throw conflict('Someone with this email already has an account', [{ path: 'email', message: 'Already in use' }]);
  let id;
  try {
    id = await User.create({ name: fullName, email, role, passwordHash: req.body.password ? await hashPassword(req.body.password) : undefined });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') throw conflict('Someone with this email already has an account', [{ path: 'email', message: 'Already in use' }]);
    throw err;
  }
  await audit(req, { action: 'account.created', entity: 'user', id, after: { email, role } });
  logger.info({ actorId: req.user.id, userId: id, role }, 'User account created');
  res.status(201).json({ data: await User.findPublicById(id) });
});

usersRouter.patch('/:id', authorize('users:manage'), validate(idParam, 'params'), validate(updateSchema), async (req, res) => {
  const target = await User.findPublicById(req.params.id);
  if (!target) throw notFound('Person not found');
  const { name: fullName, role, is_active: isActive, password: newPassword } = req.body;
  if (target.id === req.user.id && ((role && role !== target.role) || isActive === false)) {
    throw conflict('You cannot change your own role or switch off your own account. Ask another administrator.');
  }
  await User.update(target.id, {
    name: fullName,
    role,
    is_active: isActive,
    passwordHash: newPassword ? await hashPassword(newPassword) : undefined,
  });
  await audit(req, { action: 'account.updated', entity: 'user', id: target.id, before: { role: target.role, is_active: target.is_active }, after: { name: fullName, role, is_active: isActive, password: newPassword ? 'changed' : undefined } });
  logger.info(
    { actorId: req.user.id, userId: target.id, changed: Object.keys(req.body).filter((k) => req.body[k] !== undefined) },
    'User account updated',
  );
  res.json({ data: await User.findPublicById(target.id) });
});
