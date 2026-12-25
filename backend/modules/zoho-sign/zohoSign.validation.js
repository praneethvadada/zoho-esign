/**
 * Request schemas and "ready to send" checks for the signing workflow.
 */
import { z } from 'zod';
import { AADHAAR_DATA_CENTER, DATA_CENTERS } from '../../config/zohoSign.config.js';
import { ACTION_TYPES, SIGNING_METHODS, VERIFICATION_TYPES } from '../../models/DocumentSigner.js';
import { FIELD_TYPES } from '../../models/DocumentSignatureField.js';

export const MAX_SIGNERS = 25;
export const MAX_FIELDS = 300;
const MAX_EXPIRATION_DAYS = 365;

const trimmed = (max) => z.string().trim().max(max);

export const signerSchema = z
  .object({
    id: z.coerce.number().int().positive().optional(),
    recipient_name: trimmed(150).min(1, 'Name is required'),
    recipient_email: z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address')),
    recipient_phone: z
      .string()
      .trim()
      .regex(/^\d{6,15}$/, 'Phone number must be 6–15 digits without spaces or symbols')
      .optional()
      .or(z.literal('').transform(() => undefined)),
    recipient_country_code: z
      .string()
      .trim()
      .regex(/^\+?\d{1,4}$/, 'Country code must be 1–4 digits, e.g. +91')
      .transform((v) => (v.startsWith('+') ? v : `+${v}`))
      .optional()
      .or(z.literal('').transform(() => undefined)),
    designation: trimmed(150).optional(),
    signing_order: z.coerce.number().int().min(1).max(MAX_SIGNERS),
    action_type: z.enum(ACTION_TYPES),
    /** Omitted: NONE when signers sign on this website (they are already identified), else EMAIL. */
    verification_type: z.enum(VERIFICATION_TYPES).optional(),
    /** Omitted: the server default (ZOHO_SIGN_AADHAAR_DEFAULT) applies to signers. */
    signing_method: z.enum(SIGNING_METHODS).optional(),
    /** Plain text in the request; encrypted before it is stored. Omit to keep the stored code. */
    verification_code: z.string().trim().min(4).max(32).optional().or(z.literal('').transform(() => undefined)),
    private_notes: trimmed(1000).optional(),
  })
  .superRefine((s, ctx) => {
    if (s.verification_type === 'SMS' && (!s.recipient_phone || !s.recipient_country_code)) {
      ctx.addIssue({ code: 'custom', path: ['recipient_phone'], message: 'SMS verification needs a mobile number and country code' });
    }
    if (s.signing_method === 'AADHAAR' && s.action_type !== 'SIGN') {
      ctx.addIssue({ code: 'custom', path: ['signing_method'], message: 'Aadhaar eSign applies only to recipients who sign' });
    }
  });

export const signersPayloadSchema = z
  .object({
    is_sequential: z.boolean().default(true),
    signers: z.array(signerSchema).min(1, 'Add at least one recipient').max(MAX_SIGNERS),
  })
  .superRefine((payload, ctx) => {
    const seen = new Set();
    payload.signers.forEach((s, i) => {
      const key = `${s.recipient_email}|${s.action_type}`;
      if (seen.has(key)) {
        ctx.addIssue({ code: 'custom', path: ['signers', i, 'recipient_email'], message: 'This recipient already has this action' });
      }
      seen.add(key);
    });
    if (!payload.signers.some((s) => s.action_type !== 'VIEW')) {
      ctx.addIssue({ code: 'custom', path: ['signers'], message: 'At least one recipient must sign or approve' });
    }
  });

const positionSchema = z.object({
  page: z.coerce.number().int().min(0),
  x: z.coerce.number().min(0),
  y: z.coerce.number().min(0),
  width: z.coerce.number().positive(),
  height: z.coerce.number().positive(),
});

export const fieldsPayloadSchema = z.object({
  /** Page sizes in PDF points as measured by the editor (index = 0-based page number). */
  pages: z
    .array(z.object({ width: z.number().positive(), height: z.number().positive() }))
    .max(2000)
    .optional(),
  fields: z
    .array(
      z.object({
        signer_id: z.coerce.number().int().positive(),
        field_type: z.enum(FIELD_TYPES),
        field_label: trimmed(100).optional(),
        field_position: positionSchema,
        required: z.boolean().default(true),
        default_value: trimmed(255).optional(),
      }),
    )
    .max(MAX_FIELDS),
});

export const sendSettingsSchema = z
  .object({
    email_subject: trimmed(255).min(1, 'Email subject is required'),
    email_message: trimmed(2000).optional(),
    expiration_date: z.iso.date().optional(),
    email_reminders: z.boolean().default(true),
    reminder_period: z.coerce.number().int().min(1).max(30).optional(),
    is_sequential: z.boolean().optional(),
  })
  .superRefine((s, ctx) => {
    if (s.email_reminders && !s.reminder_period) {
      ctx.addIssue({ code: 'custom', path: ['reminder_period'], message: 'Choose how often reminders are sent' });
    }
  });

/** Whole days from today (UTC) until the end of the chosen expiration date. */
export function expirationDaysFromDate(isoDate, now = new Date()) {
  if (!isoDate) return null;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const [y, m, d] = isoDate.split('-').map(Number);
  const target = Date.UTC(y, m - 1, d);
  return Math.round((target - today) / 86_400_000);
}

/**
 * Check that a draft can be sent. Returns a list of human-readable problems
 * (empty when ready).
 * @param {string} [dataCenter] data centre of the connected Zoho account
 * @param {boolean} [requireAadhaar] every SIGN recipient must use Aadhaar eSign
 */
export function validateReadyToSend({ document, signers, fields, settings, dataCenter, requireAadhaar = false }) {
  const problems = [];
  const aadhaarSigners = signers.filter((s) => s.action_type === 'SIGN' && s.signing_method === 'AADHAAR');
  if (aadhaarSigners.length && dataCenter && dataCenter !== AADHAAR_DATA_CENTER) {
    problems.push({
      path: 'signers',
      message: `Aadhaar eSign needs a Zoho Sign account in the India data centre, but this app is connected to ${DATA_CENTERS[dataCenter]?.label ?? dataCenter}`,
    });
  }
  if (!document.original_file_path) problems.push({ path: 'document', message: 'The document file is missing' });
  if (!signers.length) problems.push({ path: 'signers', message: 'Add at least one recipient' });
  if (!signers.some((s) => s.action_type !== 'VIEW')) {
    problems.push({ path: 'signers', message: 'At least one recipient must sign or approve' });
  }

  if (settings?.expiration_date) {
    const days = expirationDaysFromDate(settings.expiration_date);
    if (days < 1) problems.push({ path: 'expiration_date', message: 'Expiration date must be after today' });
    else if (days > MAX_EXPIRATION_DAYS) problems.push({ path: 'expiration_date', message: `Expiration must be within ${MAX_EXPIRATION_DAYS} days` });
  }

  const pageMeta = document.page_meta && typeof document.page_meta === 'object' ? document.page_meta : null;
  const pages = Array.isArray(pageMeta?.pages) ? pageMeta.pages : null;
  const signerIds = new Set(signers.map((s) => Number(s.id)));

  for (const signer of signers) {
    if (signer.verification_type === 'OFFLINE' && !signer.verification_code_encrypted) {
      problems.push({ path: `signers.${signer.id}`, message: `${signer.recipient_name}: offline verification needs a verification code` });
    }
    if (signer.verification_type === 'SMS' && (!signer.recipient_phone || !signer.recipient_country_code)) {
      problems.push({ path: `signers.${signer.id}`, message: `${signer.recipient_name}: SMS verification needs a mobile number` });
    }
    if (requireAadhaar && signer.action_type === 'SIGN' && signer.signing_method !== 'AADHAAR') {
      problems.push({ path: `signers.${signer.id}`, message: `${signer.recipient_name}: Aadhaar eSign is required for every signer` });
    }
    const own = fields.filter((f) => Number(f.signer_id) === Number(signer.id));
    if (signer.action_type === 'VIEW' && own.length) {
      problems.push({ path: `signers.${signer.id}`, message: `${signer.recipient_name} only views the document and cannot have fields` });
    }
    if (signer.action_type === 'SIGN' && !own.some((f) => f.field_type === 'SIGNATURE')) {
      problems.push({ path: `signers.${signer.id}`, message: `${signer.recipient_name} needs at least one Signature field` });
    }
    // Zoho: "Every action except VIEW must have at least one field associated with it."
    if (signer.action_type === 'APPROVER' && !own.length) {
      problems.push({ path: `signers.${signer.id}`, message: `${signer.recipient_name} (approver) needs at least one field` });
    }
  }

  fields.forEach((f, i) => {
    if (!signerIds.has(Number(f.signer_id))) {
      problems.push({ path: `fields.${i}`, message: `Field ${i + 1} is assigned to a recipient who no longer exists` });
      return;
    }
    const p = f.field_position;
    if (pages) {
      const page = pages[p.page];
      if (!page) {
        problems.push({ path: `fields.${i}`, message: `Field ${i + 1} is on page ${p.page + 1}, but the document has ${pages.length} page(s)` });
      } else if (p.x + p.width > page.width + 0.5 || p.y + p.height > page.height + 0.5) {
        problems.push({ path: `fields.${i}`, message: `Field ${i + 1} extends beyond the edge of page ${p.page + 1}` });
      }
    }
  });

  return problems;
}
