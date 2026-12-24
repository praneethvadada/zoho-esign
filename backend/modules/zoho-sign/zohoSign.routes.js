import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { authenticate, authorize } from '../../middleware/auth.middleware.js';
import { idParam, validate } from '../../middleware/validate.middleware.js';
import { requireDocument } from '../documents/documents.access.js';
import { recallSchema } from '../documents/documents.validation.js';
import * as controller from './zohoSign.controller.js';
import { sendSettingsSchema } from './zohoSign.validation.js';
import { handleZohoWebhook, rawWebhookBody } from './zohoSign.webhook.js';

/** /api/zoho-sign: OAuth connection management. */
export const zohoSignAuthRouter = Router();
zohoSignAuthRouter.use(authenticate);
zohoSignAuthRouter.get('/connect', authorize('zoho:manage'), controller.connect);
zohoSignAuthRouter.get('/callback', authorize('zoho:manage'), controller.callback);
zohoSignAuthRouter.get('/connection-status', controller.connectionStatus);
zohoSignAuthRouter.post('/disconnect', authorize('zoho:manage'), controller.disconnect);

/** /api/documents/:id/...: signing actions that call Zoho Sign. */
export const zohoSignDocumentRouter = Router();
zohoSignDocumentRouter.use(authenticate);

// Each send/remind/recall costs Zoho API calls (and credits in production): throttle per user.
const signingActionLimiter = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => `user:${req.user?.id}`,
  message: { error: { code: 'TOO_MANY_REQUESTS', message: 'Too many signing actions. Wait a minute and try again.' } },
});

const byId = validate(idParam, 'params');
zohoSignDocumentRouter.post('/:id/send-for-signature', byId, signingActionLimiter, validate(sendSettingsSchema), requireDocument('send'), controller.sendForSignature);
zohoSignDocumentRouter.get('/:id/signing-status', byId, requireDocument('read'), controller.signingStatus);
zohoSignDocumentRouter.post('/:id/remind', byId, signingActionLimiter, requireDocument('send'), controller.remind);
zohoSignDocumentRouter.post('/:id/recall', byId, signingActionLimiter, validate(recallSchema), requireDocument('send'), controller.recall);

/** /api/webhooks/zoho-sign: called by Zoho, authenticated by HMAC instead of a session. */
export const zohoSignWebhookRouter = Router();
zohoSignWebhookRouter.post(
  '/zoho-sign',
  rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false }),
  rawWebhookBody,
  handleZohoWebhook,
);
