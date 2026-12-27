/**
 * Zoho Sign API operations. One function per documented endpoint; no
 * business rules here (those live in documents/zohoSign.sync/controller).
 *
 * Reference: https://www.zoho.com/sign/api/document-managment.html
 */
import { zohoRequest } from './zohoSign.client.js';
import { SIGNING_METHOD_TO_ZOHO, VERIFICATION_TO_ZOHO, buildActionFields } from './zohoSign.constants.js';
import { decrypt } from '../../services/crypto.service.js';
import { ZohoApiError } from '../../utils/errors.js';

function requireRequests(data, operation) {
  if (!data?.requests || typeof data.requests !== 'object') {
    throw new ZohoApiError({ message: 'Unexpected response: "requests" is missing', operation, body: data });
  }
  return data.requests;
}

/**
 * Build the "actions" array for document creation from our signer rows.
 * embedded: signers sign on this website; Zoho then sends them no emails.
 * Zoho allows embedding only for action_type SIGN.
 */
export function buildActions(signers, { isSequential, embedded = false }) {
  return signers.map((s, index) => {
    const action = {
      action_type: s.action_type,
      recipient_name: s.recipient_name,
      recipient_email: s.recipient_email,
      // Zoho ignores order for parallel requests; send it anyway for clarity.
      signing_order: isSequential ? s.signing_order : index + 1,
      ...VERIFICATION_TO_ZOHO[s.verification_type],
      ...(s.action_type === 'SIGN' ? SIGNING_METHOD_TO_ZOHO[s.signing_method ?? 'STANDARD'] : {}),
    };
    if (s.verification_type === 'OFFLINE' && s.verification_code_encrypted) {
      action.verification_code = decrypt(s.verification_code_encrypted);
    }
    if (s.verification_type === 'SMS') {
      action.recipient_countrycode = s.recipient_country_code;
      action.recipient_phonenumber = s.recipient_phone;
    }
    if (s.private_notes) action.private_notes = s.private_notes;
    if (embedded && s.action_type === 'SIGN') action.is_embedded = true;
    return action;
  });
}

/**
 * POST /requests (multipart): upload the file and create a draft with recipients.
 * Not retried automatically: a retry after a lost response could create a duplicate draft.
 */
export async function createRequest({ requestName, notes, isSequential, expirationDays, emailReminders, reminderPeriod, signers, file, embedded = false, redirectPages }) {
  const payload = {
    requests: {
      request_name: requestName,
      is_sequential: Boolean(isSequential),
      actions: buildActions(signers, { isSequential, embedded }),
    },
  };
  // Where Zoho sends an embedded signer afterwards: sign_success, sign_completed, sign_declined, sign_later.
  if (redirectPages) payload.requests.redirect_pages = redirectPages;
  if (notes) payload.requests.notes = notes;
  if (expirationDays) payload.requests.expiration_days = expirationDays;
  payload.requests.email_reminders = Boolean(emailReminders);
  if (emailReminders && reminderPeriod) payload.requests.reminder_period = reminderPeriod;

  const data = await zohoRequest('requests.create', {
    method: 'POST',
    path: '/requests',
    multipartFactory: () => {
      const form = new FormData();
      form.append('data', JSON.stringify(payload));
      form.append('file', new Blob([file.buffer], { type: file.mimeType }), file.name);
      return form;
    },
  });
  const requests = requireRequests(data, 'requests.create');
  if (!requests.request_id) throw new ZohoApiError({ message: 'Create response has no request_id', operation: 'requests.create', body: data });
  return requests;
}

/**
 * POST /requests/{id}/submit: attach fields to each action and send.
 * @param {Array<{actionId:string, actionType:string, fields:object[]}>} actions
 */
export async function submitRequest(requestId, { documentId, actions }) {
  let offset = 0;
  const zohoActions = actions.map((a) => {
    const entry = { action_id: a.actionId, action_type: a.actionType };
    if (a.fields.length) {
      entry.fields = buildActionFields(a.fields, { documentId, actionId: a.actionId, offset });
      offset += a.fields.length;
    }
    return entry;
  });
  const data = await zohoRequest('requests.submit', {
    method: 'POST',
    path: `/requests/${encodeURIComponent(requestId)}/submit`,
    form: { data: JSON.stringify({ requests: { actions: zohoActions } }) },
  });
  return requireRequests(data, 'requests.submit');
}

/**
 * POST /requests/{id}/actions/{action_id}/embedtoken: a one-time signing URL for
 * an embedded recipient, valid for two minutes. "host" is the origin of the page
 * that shows it. Send it only once: Zoho counts the query string and form body
 * together and rejects a repeated host. Retrying only mints another URL.
 */
export async function getEmbeddedSignUrl(requestId, actionId, host, environment) {
  const data = await zohoRequest('requests.embedtoken', {
    method: 'POST',
    environment,
    path: `/requests/${encodeURIComponent(requestId)}/actions/${encodeURIComponent(actionId)}/embedtoken`,
    query: { host },
    idempotent: true,
  });
  const signUrl = data?.sign_url;
  if (typeof signUrl !== 'string' || !/^https?:\/\//i.test(signUrl)) {
    throw new ZohoApiError({ message: 'Signing link response has no sign_url', operation: 'requests.embedtoken', body: data });
  }
  return signUrl;
}

/** GET /requests/{id}: authoritative status of a request and its recipients. */
export async function getRequest(requestId, environment) {
  const data = await zohoRequest('requests.get', { method: 'GET', environment, path: `/requests/${encodeURIComponent(requestId)}` });
  return requireRequests(data, 'requests.get');
}

/** POST /requests/{id}/remind: email pending recipients again. */
export async function remindRecipients(requestId, environment) {
  return zohoRequest('requests.remind', { method: 'POST', environment, path: `/requests/${encodeURIComponent(requestId)}/remind` });
}

/** POST /requests/{id}/recall: cancel signing. Recipients can no longer view or sign. */
export async function recallRequest(requestId, environment) {
  return zohoRequest('requests.recall', { method: 'POST', environment, path: `/requests/${encodeURIComponent(requestId)}/recall` });
}

/** PUT /requests/{id}/delete: move a request to Zoho's trash (used to discard failed drafts). */
export async function deleteRequest(requestId, { recallInProgress = false, reason, environment } = {}) {
  const form = {};
  if (recallInProgress) form.recall_inprogress = 'true';
  if (reason) form.reason = reason;
  return zohoRequest('requests.delete', {
    method: 'PUT',
    environment,
    path: `/requests/${encodeURIComponent(requestId)}/delete`,
    form,
    idempotent: true,
  });
}

/** GET /requests/{id}/pdf: the signed document (PDF, or ZIP for multi-file requests). */
export async function downloadSignedDocument(requestId, environment) {
  const result = await zohoRequest('requests.pdf', {
    method: 'GET', environment,
    path: `/requests/${encodeURIComponent(requestId)}/pdf`,
    responseType: 'binary',
  });
  if (!result?.buffer) throw new ZohoApiError({ message: 'Signed document download returned no file', operation: 'requests.pdf' });
  return result;
}

/** GET /requests/{id}/completioncertificate: the audit certificate (PDF). */
export async function downloadCompletionCertificate(requestId, environment) {
  const result = await zohoRequest('requests.certificate', {
    method: 'GET', environment,
    path: `/requests/${encodeURIComponent(requestId)}/completioncertificate`,
    responseType: 'binary',
  });
  if (!result?.buffer) throw new ZohoApiError({ message: 'Certificate download returned no file', operation: 'requests.certificate' });
  return result;
}

/** GET /fieldtypes: cheap authenticated call used to verify a connection works. */
export async function getFieldTypes() {
  return zohoRequest('fieldtypes.list', { method: 'GET', path: '/fieldtypes' });
}
