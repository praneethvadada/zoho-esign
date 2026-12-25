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
            declined_at = NULL, decline_reason = NULL
      WHERE document_id = ?`,
    [documentId],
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
