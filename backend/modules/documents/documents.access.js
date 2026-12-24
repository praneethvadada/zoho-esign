import { canAccessDocument } from '../../config/permissions.js';
import * as Document from '../../models/Document.js';
import { forbidden, notFound } from '../../utils/errors.js';

/**
 * Load a document and enforce role + ownership. Users who cannot even read a
 * document get 404 so its existence is not revealed.
 * @param {'read'|'write'|'send'|'delete'} action
 */
export async function loadDocumentFor(user, id, action = 'read') {
  const document = await Document.findById(id);
  if (!document || !canAccessDocument(user, document, 'read')) throw notFound('Document not found');
  if (action !== 'read' && !canAccessDocument(user, document, action)) throw forbidden();
  return document;
}

/** Middleware form: puts the document on req.document. */
export function requireDocument(action = 'read') {
  return async (req, _res, next) => {
    req.document = await loadDocumentFor(req.user, req.params.id, action);
    next();
  };
}

/** UI hints so the frontend shows only the actions the user may take. */
export function documentCapabilities(user, document) {
  const status = document.document_status;
  const canWrite = canAccessDocument(user, document, 'write');
  const canSend = canAccessDocument(user, document, 'send');
  const editable = Document.EDITABLE_STATUSES.includes(status);
  const inFlight = Document.IN_FLIGHT_STATUSES.includes(status);
  return {
    can_edit: canWrite && editable,
    can_edit_metadata: canWrite,
    can_send: canSend && editable,
    can_remind: canSend && inFlight,
    can_recall: canSend && inFlight,
    can_refresh: inFlight || status === 'completed',
    can_delete: canAccessDocument(user, document, 'delete') && ['draft', 'failed', 'recalled', 'declined', 'expired'].includes(status),
    can_download_signed: Boolean(document.signed_file_path),
    can_download_certificate: Boolean(document.certificate_file_path),
  };
}
