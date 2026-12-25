import { getPool, query } from '../db/pool.js';

export const ACTION_TYPES = Object.freeze(['SIGN', 'VIEW', 'APPROVER']);
export const VERIFICATION_TYPES = Object.freeze(['NONE', 'EMAIL', 'SMS', 'OFFLINE']);
/** STANDARD: Zoho electronic signature. AADHAAR: Aadhaar eSign is required (SIGN recipients only). */
export const SIGNING_METHODS = Object.freeze(['STANDARD', 'AADHAAR']);

export async function listByDocument(documentId, db = getPool()) {
  return query(
    `SELECT * FROM document_signers WHERE document_id = ? ORDER BY signing_order ASC, id ASC`,
    [documentId],
    db,
  );
}

export async function findById(id, db = getPool()) {
  const rows = await query('SELECT * FROM document_signers WHERE id = ?', [id], db);
  return rows[0] ?? null;
}

/** Every recipient of the given documents, grouped by document id. */
export async function listByDocuments(documentIds, db = getPool()) {
  const byDocument = new Map(documentIds.map((id) => [Number(id), []]));
  if (!documentIds.length) return byDocument;
  const rows = await query(
    `SELECT * FROM document_signers WHERE document_id IN (?) ORDER BY signing_order ASC, id ASC`,
    [documentIds],
    db,
  );
  for (const row of rows) byDocument.get(Number(row.document_id))?.push(row);
  return byDocument;
}

/**
 * "My documents": the recipient rows for one email address on documents that
 * have been sent (not drafts, failed sends or deleted documents), newest first.
 */
export async function listSentToEmail(email, excludedStatuses, limit = 100, db = getPool()) {
  return query(
    `SELECT s.id, s.document_id
       FROM document_signers s JOIN documents d ON d.id = s.document_id
      WHERE s.recipient_email = ? AND d.deleted_at IS NULL AND d.zoho_request_id IS NOT NULL
        AND d.document_status NOT IN (?)
      ORDER BY COALESCE(d.sent_at, d.created_at) DESC, s.id DESC
      LIMIT ?`,
    [String(email).toLowerCase(), excludedStatuses, limit],
    db,
  );
}

/**
 * Replace the signer list of a draft. Rows with a known id are updated (so
 * their field assignments survive), new rows are inserted, missing rows are
 * deleted (their fields cascade). Must run inside a transaction.
 * @returns {Promise<number[]>} ids in the order given
 */
export async function replaceAll(documentId, signers, conn) {
  const existing = await listByDocument(documentId, conn);
  const existingIds = new Set(existing.map((s) => Number(s.id)));
  const keepIds = new Set(signers.filter((s) => s.id && existingIds.has(Number(s.id))).map((s) => Number(s.id)));

  const toDelete = [...existingIds].filter((id) => !keepIds.has(id));
  if (toDelete.length) {
    await conn.query(`DELETE FROM document_signers WHERE document_id = ? AND id IN (?)`, [documentId, toDelete]);
  }

  // Temporarily move kept rows out of the way so the unique (document, email, action) key
  // does not collide when two recipients swap emails in one save.
  if (keepIds.size) {
    await conn.query(
      `UPDATE document_signers SET recipient_email = CONCAT('__tmp__', id, '@invalid') WHERE document_id = ? AND id IN (?)`,
      [documentId, [...keepIds]],
    );
  }

  const ids = [];
  for (const s of signers) {
    const values = [
      s.recipient_name,
      s.recipient_email.toLowerCase(),
      s.recipient_phone || null,
      s.recipient_country_code || null,
      s.designation || null,
      s.signing_order,
      s.action_type,
      s.verification_type,
      s.signing_method ?? 'STANDARD',
      s.verification_code_encrypted ?? null,
      s.private_notes || null,
    ];
    if (s.id && keepIds.has(Number(s.id))) {
      await conn.query(
        `UPDATE document_signers SET recipient_name = ?, recipient_email = ?, recipient_phone = ?, recipient_country_code = ?,
                designation = ?, signing_order = ?, action_type = ?, verification_type = ?, signing_method = ?,
                verification_code_encrypted = COALESCE(?, verification_code_encrypted), private_notes = ?
          WHERE id = ? AND document_id = ?`,
        [...values, s.id, documentId],
      );
      ids.push(Number(s.id));
    } else {
      const [res] = await conn.query(
        `INSERT INTO document_signers
          (recipient_name, recipient_email, recipient_phone, recipient_country_code, designation, signing_order,
           action_type, verification_type, signing_method, verification_code_encrypted, private_notes, document_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [...values, documentId],
      );
      ids.push(Number(res.insertId));
    }
  }
  // Verification code is only meaningful for OFFLINE verification.
  await conn.query(
    `UPDATE document_signers SET verification_code_encrypted = NULL WHERE document_id = ? AND verification_type <> 'OFFLINE'`,
    [documentId],
  );
  return ids;
}

export async function setZohoAction(id, actionId, db = getPool()) {
  await db.query(`UPDATE document_signers SET action_id = ?, action_status = 'UNOPENED' WHERE id = ?`, [actionId, id]);
}

export async function clearZohoActions(documentId, db = getPool()) {
  await db.query(
    `UPDATE document_signers SET action_id = NULL, action_status = 'PENDING', viewed_at = NULL, signed_at = NULL,
            declined_at = NULL, decline_reason = NULL, is_embedded = 0, signing_token_hash = NULL,
            signing_token_encrypted = NULL, invited_at = NULL, last_invited_at = NULL, invite_count = 0, link_opened_at = NULL
      WHERE document_id = ?`,
    [documentId],
  );
}

// ---------------------------------------------------------------------------
// Signing on this website (embedded signing)
// ---------------------------------------------------------------------------

export async function setSigningLink(id, { tokenHash, tokenEncrypted }, db = getPool()) {
  await db.query(
    `UPDATE document_signers SET is_embedded = 1, signing_token_hash = ?, signing_token_encrypted = ? WHERE id = ?`,
    [tokenHash, tokenEncrypted, id],
  );
}

export async function findBySigningTokenHash(tokenHash, db = getPool()) {
  const rows = await query('SELECT * FROM document_signers WHERE signing_token_hash = ? AND is_embedded = 1', [tokenHash], db);
  return rows[0] ?? null;
}

/** Claim the first invitation atomically: true only for the caller that should send it. */
export async function claimFirstInvite(id, db = getPool()) {
  const [res] = await db.query(
    `UPDATE document_signers SET invited_at = NOW(), last_invited_at = NOW(), invite_count = invite_count + 1
      WHERE id = ? AND invited_at IS NULL`,
    [id],
  );
  return res.affectedRows === 1;
}

export async function markReinvited(id, db = getPool()) {
  await db.query(
    `UPDATE document_signers SET invited_at = COALESCE(invited_at, NOW()), last_invited_at = NOW(), invite_count = invite_count + 1
      WHERE id = ?`,
    [id],
  );
}

export async function markLinkOpened(id, db = getPool()) {
  await db.query('UPDATE document_signers SET link_opened_at = COALESCE(link_opened_at, NOW()) WHERE id = ?', [id]);
}

/** Embedded signers whose automatic reminder is due (reminder_period days since the last email). */
export async function findDueEmbeddedReminders(inFlightStatuses, limit = 50, db = getPool()) {
  return query(
    `SELECT s.id AS signer_id, s.document_id
       FROM document_signers s JOIN documents d ON d.id = s.document_id
      WHERE d.deleted_at IS NULL AND d.signing_mode = 'embedded' AND d.document_status IN (?)
        AND d.email_reminders = 1 AND d.reminder_period IS NOT NULL
        AND s.is_embedded = 1 AND s.invited_at IS NOT NULL
        AND s.action_status NOT IN ('SIGNED', 'APPROVED', 'DECLINED')
        AND s.last_invited_at < NOW() - INTERVAL d.reminder_period DAY
      ORDER BY s.last_invited_at ASC
      LIMIT ?`,
    [inFlightStatuses, limit],
    db,
  );
}

export async function updateStatus(id, patch, db = getPool()) {
  const allowed = ['action_status', 'viewed_at', 'signed_at', 'declined_at', 'decline_reason', 'action_id'];
  const entries = Object.entries(patch).filter(([k, v]) => allowed.includes(k) && v !== undefined);
  if (!entries.length) return;
  await db.query(
    `UPDATE document_signers SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`,
    [...entries.map(([, v]) => v), id],
  );
}
