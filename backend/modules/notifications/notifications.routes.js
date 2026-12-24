import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../../middleware/auth.middleware.js';
import { idParam, validate } from '../../middleware/validate.middleware.js';
import * as Notification from '../../models/Notification.js';

export const notificationsRouter = Router();

notificationsRouter.use(authenticate);

notificationsRouter.get(
  '/',
  validate(z.object({ unread: z.enum(['true', 'false']).optional(), limit: z.coerce.number().int().min(1).max(100).default(30) }), 'query'),
  async (req, res) => {
    const { unread, limit } = req.validatedQuery;
    const [items, unreadCount] = await Promise.all([
      Notification.listForUser(req.user.id, { limit, unreadOnly: unread === 'true' }),
      Notification.unreadCount(req.user.id),
    ]);
    res.json({ data: items, unreadCount });
  },
);

notificationsRouter.post('/read-all', async (req, res) => {
  await Notification.markAllRead(req.user.id);
  res.json({ ok: true });
});

notificationsRouter.post('/:id/read', validate(idParam, 'params'), async (req, res) => {
  await Notification.markRead(req.user.id, req.params.id);
  res.json({ ok: true });
});
