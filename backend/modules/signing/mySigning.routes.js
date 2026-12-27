/**
 * My documents: signing inside your account on this platform.
 *
 * Any signed-in user sees the documents sent to their own email address and
 * signs them here; an "employee" account can do nothing else. Identity comes
 * from the login session, so no personal link is needed. Recipients are
 * matched on email, so an account's email must belong to that person.
 * Responses mention no third party.
 */
import { Router } from 'express';
import { z } from 'zod';
import { config } from '../../config/index.js';
import * as Document from '../../models/Document.js';
import * as DocumentSigner from '../../models/DocumentSigner.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { first } from '../../utils/sql.js';
import { featureOff, featureOn } from '../hr/features.js';
import { notFound } from '../../utils/errors.js';
import * as controller from '../documents/documents.controller.js';
import { limiter } from './signing.routes.js';
import { recipientState } from './signingLinks.service.js';
import { notReady, refreshAfterSigning, startSigningSession } from './signingSession.service.js';

/** Never shown in My documents: not (or not successfully) sent. */
const HIDDEN_STATUSES = ['draft', 'sending', 'failed'];

function item(document, signers, signer) {
  return {
    signer_id: Number(signer.id),
    document_id: Number(document.id),
    document_name: document.document_name,
    sender_name: document.created_by_name,
    action_type: signer.action_type,
    signing_method: signer.signing_method === 'AADHAAR' ? 'aadhaar' : 'electronic',
    state: recipientState(document, signers, signer),
    sent_at: document.sent_at,
    expires_at: document.expires_at,
    completed_at: document.completed_at,
    signed_at: signer.signed_at,
    can_download_signed: document.document_status === 'completed' && Boolean(document.signed_file_path),
  };
}

/** One of the user's own recipient rows, or 404 (whether it exists or belongs to someone else). */
async function loadMine(user, signerId) {
  const row = await DocumentSigner.findById(signerId);
  const document = row && row.recipient_email === String(user.email).toLowerCase() ? await Document.findById(row.document_id) : null;
  if (!document || !document.zoho_request_id || HIDDEN_STATUSES.includes(document.document_status)) throw notFound('Document not found');
  const signers = await DocumentSigner.listByDocument(document.id);
  return { document, signers, signer: signers.find((s) => Number(s.id) === Number(row.id)) };
}

export const mySigningRouter = Router();
mySigningRouter.use(authenticate, async (req, _res, next) => {
  // Employees use this through "Employee document access"; other accounts are not affected by the switch.
  if (req.user.role !== 'employee') return next();
  const employee = await first('SELECT id, category_id FROM employees WHERE user_id = ?', [req.user.id]);
  return next(employee && !(await featureOn('employee_documents', employee)) ? featureOff('employee_documents') : undefined);
});

mySigningRouter.get('/', async (req, res) => {
  const rows = await DocumentSigner.listSentToEmail(req.user.email, HIDDEN_STATUSES);
  const ids = [...new Set(rows.map((r) => Number(r.document_id)))];
  const [documents, signersByDocument] = await Promise.all([Document.findManyByIds(ids), DocumentSigner.listByDocuments(ids)]);
  const items = [];
  for (const row of rows) {
    const document = documents.get(Number(row.document_id));
    const signers = signersByDocument.get(Number(row.document_id)) ?? [];
    const signer = signers.find((s) => Number(s.id) === Number(row.id));
    if (document && signer) items.push(item(document, signers, signer));
  }
  res.set('Cache-Control', 'no-store');
  res.json({ data: items, pending: items.filter((i) => i.state === 'ready').length, app_name: config.appName });
});

const params = validate(z.object({ signerId: z.coerce.number().int().positive() }), 'params');

/** After signing: pull the latest status, then return this item. */
mySigningRouter.post('/:signerId/refresh', params, limiter(30), async (req, res) => {
  let mine = await loadMine(req.user, req.params.signerId);
  if (await refreshAfterSigning(mine.document)) mine = await loadMine(req.user, req.params.signerId);
  res.json({ data: item(mine.document, mine.signers, mine.signer) });
});

mySigningRouter.post('/:signerId/session', params, limiter(20), async (req, res) => {
  const { document, signers, signer } = await loadMine(req.user, req.params.signerId);
  const { state, signUrl } = await startSigningSession({ document, signers, signer, actor: { id: req.user.id }, ip: req.ip, fromAccount: true });
  if (!signUrl) throw notReady(state);
  res.set('Cache-Control', 'no-store');
  res.json({ data: { sign_url: signUrl } });
});

/** The signed copy, for anyone who was a recipient of the completed document. */
mySigningRouter.get('/:signerId/signed', params, async (req, res) => {
  const { document } = await loadMine(req.user, req.params.signerId);
  if (document.document_status !== 'completed') throw notFound('The signed document is not available yet');
  req.document = document;
  await controller.downloadSigned(req, res);
});
