import path from 'node:path';
import { zohoSignConfig } from '../../config/zohoSign.config.js';
import { withTransaction } from '../../db/pool.js';
import * as Document from '../../models/Document.js';
import * as DocumentActivity from '../../models/DocumentActivity.js';
import * as DocumentSignatureField from '../../models/DocumentSignatureField.js';
import * as DocumentSigner from '../../models/DocumentSigner.js';
import { encrypt } from '../../services/crypto.service.js';
import * as storage from '../../services/storage.service.js';
import { badRequest, conflict, unprocessable } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import * as ZohoSign from '../zoho-sign/zohoSign.service.js';
import { documentMetadataSchema } from './documents.validation.js';

/**
 * Store uploaded files and create one draft document per file. Files are
 * written first; if the database insert fails they are removed again.
 */
export async function createFromUploads({ files, body, user, ip }) {
  const metas = files.map((file, i) => {
    const perFile = body.metadata[i] ?? {};
    const fallbackName = path.parse(file.safeName).name;
    const parsed = documentMetadataSchema.safeParse({
      document_name: perFile.document_name ?? (files.length === 1 ? body.document_name : undefined) ?? fallbackName,
      description: perFile.description ?? body.description,
      category: perFile.category ?? body.category,
    });
    if (!parsed.success) throw badRequest(`Invalid details for "${file.safeName}"`, parsed.error.issues);
    return parsed.data;
  });

  const saved = [];
  try {
    for (const file of files) {
      saved.push(await storage.save('originals', `.${file.detectedType}`, file.buffer));
    }
    const ids = await withTransaction(async (conn) => {
      const created = [];
      for (let i = 0; i < files.length; i++) {
        const id = await Document.create(
          {
            ...metas[i],
            original_file_name: files[i].safeName,
            original_file_path: saved[i].key,
            original_mime_type: files[i].detectedMime,
            original_file_size: saved[i].size,
            original_file_sha256: saved[i].sha256,
            created_by: user.id,
          },
          conn,
        );
        await DocumentActivity.log(
          { documentId: id, type: 'uploaded', description: `Uploaded "${files[i].safeName}"`, actor: { id: user.id }, ip, metadata: { size: saved[i].size, sha256: saved[i].sha256 } },
          conn,
        );
        created.push(id);
      }
      return created;
    });
    return ids;
  } catch (err) {
    await Promise.all(saved.map((s) => storage.remove(s.key).catch(() => {})));
    throw err;
  }
}

export async function updateMetadata({ document, patch, user, ip }) {
  if (patch.document_name !== undefined && !Document.EDITABLE_STATUSES.includes(document.document_status)) {
    throw conflict('The document name can only be changed before it is sent');
  }
  const changes = {};
  for (const key of ['document_name', 'description', 'category']) {
    if (patch[key] !== undefined) changes[key] = patch[key] === '' ? null : patch[key];
  }
  await withTransaction(async (conn) => {
    await Document.update(document.id, changes, conn);
    await DocumentActivity.log(
      { documentId: document.id, type: 'updated', description: `Details updated (${Object.keys(changes).join(', ')})`, actor: { id: user.id }, ip },
      conn,
    );
  });
}

function assertEditable(document) {
  if (!Document.EDITABLE_STATUSES.includes(document.document_status)) {
    throw conflict(`Recipients and fields cannot be changed once a document is ${document.document_status.replace(/_/g, ' ')}`);
  }
}

/**
 * Signing method actually stored: only signers can use Aadhaar; "required" forces
 * it whatever the client sent; otherwise an omitted value takes the server default.
 */
export function resolveSigningMethod(s, cfg = zohoSignConfig) {
  if (s.action_type !== 'SIGN') return 'STANDARD';
  if (cfg.requireAadhaar) return 'AADHAAR';
  return s.signing_method ?? (cfg.aadhaarDefault ? 'AADHAAR' : 'STANDARD');
}

/**
 * Verification actually stored when the client sends none. Signers on this
 * website are already identified (their login or personal link), and the
 * provider's email/SMS codes would arrive under its own brand.
 */
export function resolveVerificationType(s, cfg = zohoSignConfig) {
  return s.verification_type ?? (cfg.embeddedSigning ? 'NONE' : 'EMAIL');
}

/** Sequential: renumber 1..n in the requested order. Parallel: everyone gets order 1. */
export function normaliseSigningOrder(signers, isSequential) {
  if (!isSequential) return signers.map((s) => ({ ...s, signing_order: 1 }));
  return [...signers]
    .map((s, index) => ({ s, index }))
    .sort((a, b) => a.s.signing_order - b.s.signing_order || a.index - b.index)
    .map(({ s }, i) => ({ ...s, signing_order: i + 1 }));
}

export async function replaceSigners({ document, payload, user, ip }) {
  assertEditable(document);
  const existing = await DocumentSigner.listByDocument(document.id);
  const existingById = new Map(existing.map((s) => [Number(s.id), s]));
  for (const s of payload.signers) {
    if (s.id && !existingById.has(Number(s.id))) throw badRequest(`Recipient ${s.id} does not belong to this document`);
    if (s.verification_type === 'OFFLINE' && !s.verification_code && !existingById.get(Number(s.id))?.verification_code_encrypted) {
      throw unprocessable('Offline verification needs a verification code', [{ path: 'verification_code', message: `Enter a code for ${s.recipient_name}` }]);
    }
  }
  const ordered = normaliseSigningOrder(payload.signers, payload.is_sequential).map((s) => ({
    ...s,
    signing_method: resolveSigningMethod(s),
    verification_type: resolveVerificationType(s),
    verification_code_encrypted: s.verification_type === 'OFFLINE' && s.verification_code ? encrypt(s.verification_code) : null,
  }));
  await withTransaction(async (conn) => {
    await DocumentSigner.replaceAll(document.id, ordered, conn);
    await Document.update(document.id, { is_sequential: payload.is_sequential ? 1 : 0 }, conn);
    await DocumentActivity.log(
      {
        documentId: document.id,
        type: 'signers_updated',
        description: `Recipients updated: ${ordered
          .map((s) => `${s.recipient_name} (${s.action_type}${s.action_type === 'SIGN' && s.signing_method === 'AADHAAR' ? ', Aadhaar eSign' : ''})`)
          .join(', ')}`,
        actor: { id: user.id },
        ip,
        metadata: { is_sequential: payload.is_sequential, count: ordered.length },
      },
      conn,
    );
  });
  return DocumentSigner.listByDocument(document.id);
}

export async function replaceFields({ document, payload, user, ip }) {
  assertEditable(document);
  const signers = await DocumentSigner.listByDocument(document.id);
  const signerById = new Map(signers.map((s) => [Number(s.id), s]));
  payload.fields.forEach((f, i) => {
    const signer = signerById.get(Number(f.signer_id));
    if (!signer) throw badRequest(`Field ${i + 1} is assigned to a recipient that does not belong to this document`);
    if (signer.action_type === 'VIEW') throw badRequest(`${signer.recipient_name} only views the document and cannot have fields`);
  });
  if (payload.pages) {
    payload.fields.forEach((f, i) => {
      const page = payload.pages[f.field_position.page];
      if (!page) throw badRequest(`Field ${i + 1} is on a page that does not exist`);
    });
  }
  await withTransaction(async (conn) => {
    await DocumentSignatureField.replaceAll(document.id, payload.fields, conn);
    if (payload.pages) await Document.update(document.id, { page_meta: { page_count: payload.pages.length, pages: payload.pages, unit: 'pt' } }, conn);
    await DocumentActivity.log(
      { documentId: document.id, type: 'fields_updated', description: `Signature fields updated (${payload.fields.length} field(s))`, actor: { id: user.id }, ip },
      conn,
    );
  });
  return DocumentSignatureField.listByDocument(document.id);
}

export async function softDelete({ document, user, ip }) {
  const allowed = ['draft', 'failed', 'recalled', 'declined', 'expired'];
  if (!allowed.includes(document.document_status)) {
    throw conflict(
      document.document_status === 'completed'
        ? 'Completed documents are retained as signed records and cannot be deleted'
        : 'Recall the document before deleting it',
    );
  }
  // Clean up an orphaned Zoho draft from a failed send (best effort).
  if (document.document_status === 'failed' && document.zoho_request_id) {
    await ZohoSign.deleteRequest(document.zoho_request_id, { environment: document.zoho_environment }).catch((err) => logger.warn({ err: err.message }, 'Could not delete Zoho draft'));
  }
  await withTransaction(async (conn) => {
    await Document.update(document.id, { deleted_at: new Date() }, conn);
    await DocumentActivity.log({ documentId: document.id, type: 'deleted', description: 'Document deleted', actor: { id: user.id }, ip }, conn);
  });
}

/** Signers as returned to the browser: never includes the verification code or signing-link token. */
export function publicSigner(s) {
  const { verification_code_encrypted: code, signing_token_hash: tokenHash, signing_token_encrypted: _token, ...rest } = s;
  return { ...rest, is_embedded: Boolean(s.is_embedded), has_verification_code: Boolean(code), has_signing_link: Boolean(tokenHash) };
}
