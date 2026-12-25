import { canReadAll } from '../../config/permissions.js';
import * as Document from '../../models/Document.js';
import * as DocumentActivity from '../../models/DocumentActivity.js';
import * as DocumentSignatureField from '../../models/DocumentSignatureField.js';
import * as DocumentSigner from '../../models/DocumentSigner.js';
import * as User from '../../models/User.js';
import * as storage from '../../services/storage.service.js';
import { notFound } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { documentCapabilities } from './documents.access.js';
import * as service from './documents.service.js';

function scopeFor(user) {
  return canReadAll(user) ? {} : { ownerId: user.id };
}

export function serializeDocument(doc, user) {
  return {
    id: Number(doc.id),
    document_name: doc.document_name,
    description: doc.description,
    category: doc.category,
    original_file_name: doc.original_file_name,
    original_mime_type: doc.original_mime_type,
    original_file_size: doc.original_file_size,
    page_meta: doc.page_meta,
    signed_mime_type: doc.signed_mime_type,
    document_status: doc.document_status,
    zoho_request_status: doc.zoho_request_status,
    zoho_environment: doc.zoho_environment,
    has_zoho_request: Boolean(doc.zoho_request_id),
    is_sequential: Boolean(doc.is_sequential),
    signing_mode: doc.signing_mode ?? 'email',
    email_subject: doc.email_subject,
    email_message: doc.email_message,
    expiration_days: doc.expiration_days,
    expires_at: doc.expires_at,
    email_reminders: Boolean(doc.email_reminders),
    reminder_period: doc.reminder_period,
    last_error: doc.last_error,
    sent_at: doc.sent_at,
    completed_at: doc.completed_at,
    last_synced_at: doc.last_synced_at,
    last_reminded_at: doc.last_reminded_at,
    created_by: Number(doc.created_by),
    created_by_name: doc.created_by_name,
    created_at: doc.created_at,
    updated_at: doc.updated_at,
    capabilities: documentCapabilities(user, doc),
  };
}

export async function upload(req, res) {
  const ids = await service.createFromUploads({ files: req.files, body: req.body, user: req.user, ip: req.ip });
  const documents = await Promise.all(ids.map((id) => Document.findById(id)));
  res.status(201).json({ data: documents.map((d) => serializeDocument(d, req.user)) });
}

export async function list(req, res) {
  const q = req.validatedQuery;
  const { rows, total } = await Document.list({ ...q, scope: scopeFor(req.user) });
  res.json({
    data: rows.map((r) => ({
      ...r,
      id: Number(r.id),
      signer_count: Number(r.signer_count),
      signed_count: Number(r.signed_count),
      has_signed_file: Boolean(r.has_signed_file),
      has_certificate: Boolean(r.has_certificate),
    })),
    pagination: { page: q.page, pageSize: q.pageSize, total, totalPages: Math.max(1, Math.ceil(total / q.pageSize)) },
  });
}

export async function stats(req, res) {
  res.json({ data: await Document.stats(scopeFor(req.user)) });
}

export async function categories(req, res) {
  res.json({ data: await Document.categories(scopeFor(req.user)) });
}

export async function getOne(req, res) {
  const doc = req.document;
  const [signers, fields] = await Promise.all([DocumentSigner.listByDocument(doc.id), DocumentSignatureField.listByDocument(doc.id)]);
  // Recipients with an account here sign from "My documents" after logging in.
  const accounts = await User.activeEmails(signers.map((s) => s.recipient_email));
  res.json({
    data: {
      ...serializeDocument(doc, req.user),
      signers: signers.map((s) => ({ ...service.publicSigner(s), has_account: accounts.has(s.recipient_email) })),
      fields,
    },
  });
}

export async function update(req, res) {
  await service.updateMetadata({ document: req.document, patch: req.body, user: req.user, ip: req.ip });
  res.json({ data: serializeDocument(await Document.findById(req.document.id), req.user) });
}

export async function replaceSigners(req, res) {
  const signers = await service.replaceSigners({ document: req.document, payload: req.body, user: req.user, ip: req.ip });
  res.json({ data: signers.map(service.publicSigner) });
}

export async function replaceFields(req, res) {
  const fields = await service.replaceFields({ document: req.document, payload: req.body, user: req.user, ip: req.ip });
  res.json({ data: fields });
}

export async function remove(req, res) {
  await service.softDelete({ document: req.document, user: req.user, ip: req.ip });
  res.status(204).end();
}

export async function activity(req, res) {
  const rows = await DocumentActivity.listByDocument(req.document.id);
  res.json({ data: rows });
}

function contentDisposition(type, filename) {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '');
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function baseName(doc) {
  return (doc.document_name || 'document').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 150);
}

/**
 * Stream a stored file after re-checking its SHA-256 (detects tampering on disk).
 */
async function sendStoredFile(req, res, { key, expectedSha256, mime, filename, activityType, label }) {
  if (!key || !(await storage.exists(key))) throw notFound(`${label} is not available`);
  if (expectedSha256) {
    const actual = await storage.hashFile(key);
    if (actual !== expectedSha256) {
      logger.error({ documentId: req.document.id, key }, 'Stored file failed integrity check');
      throw notFound(`${label} failed its integrity check. Contact an administrator.`);
    }
  }
  const inline = req.query.disposition === 'inline' && mime === 'application/pdf';
  await DocumentActivity.log({
    documentId: req.document.id,
    type: activityType,
    description: `${label} ${inline ? 'previewed' : 'downloaded'}`,
    actor: { id: req.user.id },
    ip: req.ip,
  });
  res.setHeader('Content-Type', mime);
  res.setHeader('Content-Disposition', contentDisposition(inline ? 'inline' : 'attachment', filename));
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  await new Promise((resolve, reject) => {
    const stream = storage.createReadStream(key);
    stream.on('error', reject);
    res.on('finish', resolve);
    res.on('close', resolve);
    stream.pipe(res);
  });
}

export async function downloadOriginal(req, res) {
  const doc = req.document;
  await sendStoredFile(req, res, {
    key: doc.original_file_path,
    expectedSha256: doc.original_file_sha256,
    mime: doc.original_mime_type,
    filename: doc.original_file_name,
    activityType: 'downloaded_original',
    label: 'Original document',
  });
}

export async function downloadSigned(req, res) {
  const doc = req.document;
  const isZip = doc.signed_mime_type === 'application/zip';
  await sendStoredFile(req, res, {
    key: doc.signed_file_path,
    expectedSha256: doc.signed_file_sha256,
    mime: doc.signed_mime_type || 'application/pdf',
    filename: `${baseName(doc)} - signed.${isZip ? 'zip' : 'pdf'}`,
    activityType: 'downloaded_signed',
    label: 'Signed document',
  });
}

export async function downloadCertificate(req, res) {
  const doc = req.document;
  await sendStoredFile(req, res, {
    key: doc.certificate_file_path,
    expectedSha256: doc.certificate_file_sha256,
    mime: 'application/pdf',
    filename: `${baseName(doc)} - completion certificate.pdf`,
    activityType: 'downloaded_certificate',
    label: 'Completion certificate',
  });
}
