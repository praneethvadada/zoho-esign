import { getPool, query } from '../db/pool.js';

/**
 * Append-only audit log. There is intentionally no update or delete function.
 * @param {object} entry
 * @param {number} entry.documentId
 * @param {string} entry.type e.g. uploaded, sent, recipient_signed
 * @param {string} entry.description human-readable sentence
 * @param {{id?:number, email?:string, type?:'user'|'recipient'|'zoho'|'system'}} [entry.actor]
 * @param {string} [entry.ip]
 * @param {object} [entry.metadata]
 */
export async function log({ documentId, type, description, actor = {}, ip = null, metadata = null }, db = getPool()) {
  await db.query(
    `INSERT INTO document_activity_logs
      (document_id, activity_type, description, performed_by, actor_type, actor_email, ip_address, metadata)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      documentId,
      type,
      String(description).slice(0, 1000),
      actor.id ?? null,
      actor.type ?? (actor.id ? 'user' : 'system'),
      actor.email ?? null,
      ip,
      metadata ? JSON.stringify(metadata) : null,
    ],
  );
}

export async function listByDocument(documentId, { limit = 200 } = {}) {
  return query(
    `SELECT a.id, a.activity_type, a.description, a.actor_type, a.actor_email, a.metadata, a.created_at,
            u.name AS performed_by_name, u.email AS performed_by_email
       FROM document_activity_logs a LEFT JOIN users u ON u.id = a.performed_by
      WHERE a.document_id = ?
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT ?`,
    [documentId, limit],
  );
}
