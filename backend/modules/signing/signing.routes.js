/**
 * Signing on this website.
 *
 * /api/public/signing: used by signers without an account. They prove who
 * they are with the personal token from their email, sent in the request body
 * (never the URL) so it stays out of logs. Responses mention no third party.
 * (Signers with an account use /api/me/signing: mySigning.routes.js.)
 *
 * /api/documents/:id/signers/:signerId/...: sender actions (resend, copy link).
 */
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../../config/index.js';
import * as Document from '../../models/Document.js';
import * as DocumentSigner from '../../models/DocumentSigner.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { notFound } from '../../utils/errors.js';
import { requireDocument } from '../documents/documents.access.js';
import { SIGNING_TOKEN_PATTERN, hashSigningToken, resendInvite, revealSigningLink, signerState } from './signingLinks.service.js';
import { refreshAfterSigning, startSigningSession } from './signingSession.service.js';

export const limiter = (limit) =>
  rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'TOO_MANY_REQUESTS', message: 'Too many attempts. Please wait a minute and try again.' } },
  });

const tokenBody = z.object({
  token: z.string().regex(SIGNING_TOKEN_PATTERN, 'This signing link is not valid'),
  refresh: z.boolean().optional(),
});

async function loadByToken(token) {
  const signer = await DocumentSigner.findBySigningTokenHash(hashSigningToken(token));
  const document = signer ? await Document.findById(signer.document_id) : null;
  // One answer for unknown, deleted and never-embedded links: nothing to probe.
  if (!signer || !document || document.signing_mode !== 'embedded') throw notFound('This signing link is not valid or is no longer available');
  const signers = await DocumentSigner.listByDocument(document.id);
  return { document, signers, signer: signers.find((s) => Number(s.id) === Number(signer.id)) ?? signer };
}

function view(document, signers, signer) {
  return {
    app_name: config.appName,
    document_name: document.document_name,
    sender_name: document.created_by_name,
    recipient_name: signer.recipient_name,
    signing_method: signer.signing_method === 'AADHAAR' ? 'aadhaar' : 'electronic',
    expires_at: document.expires_at,
    state: signerState(document, signers, signer),
  };
}

export const publicSigningRouter = Router();

publicSigningRouter.post('/lookup', limiter(60), validate(tokenBody), async (req, res) => {
  let { document, signers, signer } = await loadByToken(req.body.token);
  if (req.body.refresh && (await refreshAfterSigning(document))) ({ document, signers, signer } = await loadByToken(req.body.token));
  res.json({ data: view(document, signers, signer) });
});

publicSigningRouter.post('/session', limiter(20), validate(tokenBody.pick({ token: true })), async (req, res) => {
  const { document, signers, signer } = await loadByToken(req.body.token);
  const { state, signUrl } = await startSigningSession({ document, signers, signer, actor: { type: 'recipient', email: signer.recipient_email }, ip: req.ip });
  if (!signUrl) {
    return res.status(409).json({ error: { code: 'NOT_READY', message: 'This document cannot be signed right now', details: [{ path: 'state', message: state }] }, data: view(document, signers, signer) });
  }
  res.set('Cache-Control', 'no-store');
  res.json({ data: { sign_url: signUrl } });
});

/** Sender actions on one recipient's signing link. */
export const signingLinkRouter = Router();
signingLinkRouter.use(authenticate);
const params = validate(z.object({ id: z.coerce.number().int().positive(), signerId: z.coerce.number().int().positive() }), 'params');

signingLinkRouter.post('/:id/signers/:signerId/resend-link', params, limiter(20), requireDocument('send'), async (req, res) => {
  res.json({ data: await resendInvite({ document: req.document, signerId: req.params.signerId, user: req.user, ip: req.ip }) });
});

signingLinkRouter.post('/:id/signers/:signerId/signing-link', params, limiter(20), requireDocument('send'), async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ data: await revealSigningLink({ document: req.document, signerId: req.params.signerId, user: req.user, ip: req.ip }) });
});
