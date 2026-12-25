/**
 * Every mapping between this application's vocabulary and Zoho Sign's lives
 * here, so assumptions about the API are in one reviewable place.
 *
 * Sources (Dec 2026):
 *  - field types: https://www.zoho.com/sign/api/document-managment/update-document.html
 *  - request statuses: https://www.zoho.com/sign/api/document-managment/get-document-list.html
 *    (all | completed | scheduled | inprogress | correction | rejected | expired | recalled | draft)
 *    and basic-concepts.md, which also mentions "declined"
 *  - action statuses: basic-concepts.md (UNOPENED, VIEWED, SIGNED) + NOACTION in create responses
 *  - webhook operation types: help.zoho.com webhooks-management article
 */
import { zohoSignConfig } from '../../config/zohoSign.config.js';

/**
 * Our field types → Zoho field_type_name and the group key used in the
 * grouped "fields" object of update/submit requests.
 */
export const FIELD_TYPE_MAP = Object.freeze({
  SIGNATURE: { zohoType: 'Signature', group: 'image_fields', defaultSize: { width: 150, height: 40 } },
  INITIALS: { zohoType: 'Initial', group: 'image_fields', defaultSize: { width: 60, height: 30 } },
  FULL_NAME: { zohoType: 'Name', group: 'text_fields', defaultSize: { width: 160, height: 20 }, extra: { name_format: 'FULL_NAME' } },
  EMAIL: { zohoType: 'Email', group: 'text_fields', defaultSize: { width: 180, height: 20 } },
  // "Date" is the signing date filled automatically by Zoho ("CustomDate" would be signer-chosen).
  DATE: { zohoType: 'Date', group: 'date_fields', defaultSize: { width: 100, height: 20 } },
  TEXT: { zohoType: 'Textfield', group: 'text_fields', defaultSize: { width: 160, height: 20 } },
  CHECKBOX: { zohoType: 'Checkbox', group: 'check_boxes', defaultSize: { width: 14, height: 14 } },
});

export const VERIFICATION_TO_ZOHO = Object.freeze({
  NONE: { verify_recipient: false },
  EMAIL: { verify_recipient: true, verification_type: 'EMAIL' },
  SMS: { verify_recipient: true, verification_type: 'SMS' },
  OFFLINE: { verify_recipient: true, verification_type: 'OFFLINE' },
});

/**
 * Digital signature providers a signer may use, sent as "allowed_cloud_provider_ids"
 * on the action. API IDs from
 * https://www.zoho.com/sign/api/how-tos/sign-documents-with-digital-signature-providers.html
 * (Zoho Sign = 10, Aadhaar eSign = 25, India only). A single ID enforces that provider.
 * STANDARD sends nothing, which keeps Zoho's default behaviour.
 */
export const AADHAAR_PROVIDER_ID = 25;
export const SIGNING_METHOD_TO_ZOHO = Object.freeze({
  STANDARD: {},
  AADHAAR: { allowed_cloud_provider_ids: [AADHAAR_PROVIDER_ID] },
});

/**
 * Zoho page numbers are zero-based in every documented example
 * ("page_no": 0 for the first page). Our field_position.page is also 0-based.
 */
export const ZOHO_PAGE_NUMBER_BASE = 0;

/**
 * Convert a stored field into a Zoho field object.
 *
 * ASSUMPTION (not stated in Zoho's docs): x_coord/y_coord/abs_width/abs_height
 * are PDF points measured from the page's top-left corner. Our editor stores
 * exactly that, so if sandbox testing shows a different unit, only this
 * function needs to change.
 */
export function toZohoField(field, { documentId, actionId, index }) {
  const def = FIELD_TYPE_MAP[field.field_type];
  if (!def) throw new Error(`Unsupported field type ${field.field_type}`);
  const pos = field.field_position;
  const zohoField = {
    field_type_name: def.zohoType,
    field_name: `${def.zohoType}_${index + 1}`,
    field_label: field.field_label || def.zohoType,
    document_id: documentId,
    action_id: actionId,
    page_no: Number(pos.page) + ZOHO_PAGE_NUMBER_BASE,
    x_coord: Math.round(Number(pos.x)),
    y_coord: Math.round(Number(pos.y)),
    abs_width: Math.max(1, Math.round(Number(pos.width))),
    abs_height: Math.max(1, Math.round(Number(pos.height))),
    is_mandatory: Boolean(field.required),
    ...(def.extra ?? {}),
  };
  if (field.field_type === 'TEXT' && field.default_value) zohoField.default_value = field.default_value;
  return { group: def.group, field: zohoField };
}

/** Build the "fields" value for one action in the configured format. */
export function buildActionFields(fields, ctx) {
  const converted = fields.map((f, i) => toZohoField(f, { ...ctx, index: ctx.offset + i }));
  if (zohoSignConfig.fieldsFormat === 'flat') return converted.map((c) => c.field);
  const grouped = {};
  for (const { group, field } of converted) (grouped[group] ??= []).push(field);
  return grouped;
}

// ---------------------------------------------------------------------------
// Status mapping
// ---------------------------------------------------------------------------

/** Normalise a Zoho action_status to the values stored in document_signers.action_status. */
export function normaliseActionStatus(raw, actionType) {
  const status = String(raw ?? '').toUpperCase();
  switch (status) {
    case 'SIGNED':
    case 'COMPLETED':
      return actionType === 'APPROVER' ? 'APPROVED' : 'SIGNED';
    case 'APPROVED':
      return 'APPROVED';
    case 'DECLINED':
    case 'REJECTED':
      return 'DECLINED';
    case 'VIEWED':
      return 'VIEWED';
    case 'UNOPENED':
    case 'NOACTION':
    case '':
      return 'UNOPENED';
    default:
      return null; // unknown: caller keeps the current value
  }
}

/** Has this recipient finished their part? */
export function isSignerDone(signer) {
  if (signer.action_type === 'VIEW') return ['VIEWED', 'SIGNED', 'APPROVED'].includes(signer.action_status);
  return ['SIGNED', 'APPROVED'].includes(signer.action_status);
}

/**
 * Recipients who must act next: everyone not done in a parallel request, or
 * the lowest open signing order in a sequential one. Viewers never block.
 */
export function nextSigners(document, signers) {
  const open = signers.filter((s) => s.action_type !== 'VIEW' && !isSignerDone(s) && s.action_status !== 'DECLINED');
  if (!document.is_sequential || !open.length) return open;
  const nextOrder = Math.min(...open.map((s) => s.signing_order));
  return open.filter((s) => s.signing_order === nextOrder);
}

/**
 * Map Zoho's request_status (plus recipient progress) to our document_status.
 * Returns null when the value is unknown or carries no new information.
 */
export function mapRequestStatus(rawStatus, signers) {
  const status = String(rawStatus ?? '').toLowerCase();
  switch (status) {
    case 'completed':
      return 'completed';
    case 'declined':
    case 'rejected':
      return 'declined';
    case 'expired':
      return 'expired';
    case 'recalled':
      return 'recalled';
    case 'inprogress':
    case 'in_progress':
    case 'scheduled':
    case 'correction': {
      const signing = signers.filter((s) => s.action_type !== 'VIEW');
      const done = signing.filter(isSignerDone).length;
      return done > 0 ? 'partially_signed' : 'awaiting_signature';
    }
    default:
      return null;
  }
}

/** Webhook operation_type → activity type + whether it identifies a recipient action. */
export const WEBHOOK_OPERATIONS = Object.freeze({
  RequestSubmitted: { activity: 'zoho_submitted', label: 'Zoho Sign sent the document to recipients' },
  RequestViewed: { activity: 'recipient_viewed', signerStatus: 'VIEWED', label: 'viewed the document' },
  RequestSigningSuccess: { activity: 'recipient_signed', signerStatus: 'SIGNED', label: 'signed the document' },
  RequestApproved: { activity: 'recipient_approved', signerStatus: 'APPROVED', label: 'approved the document' },
  RequestRejected: { activity: 'recipient_declined', signerStatus: 'DECLINED', label: 'declined to sign' },
  RequestForwarded: { activity: 'recipient_forwarded', label: 'forwarded/reassigned the document' },
  RequestReassigned: { activity: 'recipient_forwarded', label: 'reassigned the document' },
  RequestCompleted: { activity: 'zoho_completed', label: 'All recipients completed the document' },
  RequestRecalled: { activity: 'zoho_recalled', label: 'The document was recalled' },
  RequestExpired: { activity: 'zoho_expired', label: 'The document expired' },
});

/** Response keys kept when storing Zoho responses (keeps rows small, drops nothing sensitive we need). */
export function trimRequestResponse(requests) {
  if (!requests || typeof requests !== 'object') return null;
  const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj?.[k] !== undefined).map((k) => [k, obj[k]]));
  return {
    ...pick(requests, [
      'request_id',
      'request_name',
      'request_status',
      'is_sequential',
      'expiration_days',
      'expire_by',
      'email_reminders',
      'reminder_period',
      'sign_submitted_time',
      'created_time',
      'modified_time',
      'action_time',
      'sign_percentage',
    ]),
    document_ids: (requests.document_ids ?? []).map((d) => pick(d, ['document_id', 'document_name', 'total_pages'])),
    actions: (requests.actions ?? []).map((a) =>
      pick(a, ['action_id', 'action_type', 'recipient_name', 'recipient_email', 'signing_order', 'action_status', 'verification_type', 'allowed_cloud_provider_ids']),
    ),
  };
}

/** Convert Zoho epoch-millisecond timestamps (number or numeric string) to Date. */
export function fromZohoTime(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n < 1e12 ? n * 1000 : n);
}
