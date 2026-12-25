import { getPool, query } from '../db/pool.js';

export const DOCUMENT_STATUSES = Object.freeze([
  'draft',
  'sending',
  'awaiting_signature',
  'partially_signed',
  'completed',
  'declined',
  'expired',
  'recalled',
  'failed',
]);

/** States in which Zoho is still collecting signatures. */
export const IN_FLIGHT_STATUSES = Object.freeze(['awaiting_signature', 'partially_signed']);
/** States that never change again (out-of-order events must not regress them). */
export const TERMINAL_STATUSES = Object.freeze(['completed', 'declined', 'expired', 'recalled']);
/** States in which the draft (file, signers, fields, metadata name) may still be edited. */
export const EDITABLE_STATUSES = Object.freeze(['draft', 'failed']);

const UPDATABLE_COLUMNS = new Set([
  'document_name',
  'description',
  'category',
  'page_meta',
  'signed_file_path',
  'signed_mime_type',
  'signed_file_sha256',
  'certificate_file_path',
  'certificate_file_sha256',
  'zoho_request_id',
  'zoho_document_id',
  'zoho_request_status',
  'zoho_environment',
  'zoho_last_response',
  'document_status',
  'is_sequential',
  'signing_mode',
  'email_subject',
  'email_message',
  'expiration_days',
  'expires_at',
  'email_reminders',
  'reminder_period',
  'last_error',
  'sent_at',
  'completed_at',
  'last_synced_at',
  'next_sync_at',
  'sync_failures',
  'last_reminded_at',
  'file_fetch_attempts',
  'deleted_at',
]);

const JSON_COLUMNS = new Set(['page_meta', 'zoho_last_response']);

const SORTABLE = Object.freeze({
  id: 'd.id',
  document_name: 'd.document_name',
  created_at: 'd.created_at',
  updated_at: 'd.updated_at',
  document_status: 'd.document_status',
  signer_count: 'signer_count',
});

export async function create(doc, db = getPool()) {
  const [result] = await db.query(
    `INSERT INTO documents
      (document_name, description, category, original_file_name, original_file_path, original_mime_type,
       original_file_size, original_file_sha256, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      doc.document_name,
      doc.description ?? null,
      doc.category ?? null,
      doc.original_file_name,
      doc.original_file_path,
      doc.original_mime_type,
      doc.original_file_size,
      doc.original_file_sha256,
      doc.created_by,
    ],
  );
  return result.insertId;
}

export async function findById(id, db = getPool(), { forUpdate = false, includeDeleted = false } = {}) {
  const rows = await query(
    `SELECT d.*, u.name AS created_by_name, u.email AS created_by_email
       FROM documents d JOIN users u ON u.id = d.created_by
      WHERE d.id = ? ${includeDeleted ? '' : 'AND d.deleted_at IS NULL'}
      ${forUpdate ? 'FOR UPDATE' : ''}`,
    [id],
    db,
  );
  return rows[0] ?? null;
}

/** Several documents (not deleted) with their owner's name, keyed by id. */
export async function findManyByIds(ids, db = getPool()) {
  if (!ids.length) return new Map();
  const rows = await query(
    `SELECT d.*, u.name AS created_by_name, u.email AS created_by_email
       FROM documents d JOIN users u ON u.id = d.created_by
      WHERE d.id IN (?) AND d.deleted_at IS NULL`,
    [ids],
    db,
  );
  return new Map(rows.map((r) => [Number(r.id), r]));
}

export async function findByZohoRequestId(requestId, db = getPool()) {
  const rows = await query('SELECT * FROM documents WHERE zoho_request_id = ? AND deleted_at IS NULL', [requestId], db);
  return rows[0] ?? null;
}

/** Update whitelisted columns. Returns affected row count. */
export async function update(id, patch, db = getPool(), { whereStatusIn } = {}) {
  const entries = Object.entries(patch).filter(([key]) => UPDATABLE_COLUMNS.has(key));
  if (!entries.length) return 0;
  const sets = entries.map(([key]) => `${key} = ?`).join(', ');
  const values = entries.map(([key, value]) =>
    JSON_COLUMNS.has(key) && value !== null && value !== undefined ? JSON.stringify(value) : value,
  );
  let sql = `UPDATE documents SET ${sets} WHERE id = ? AND deleted_at IS NULL`;
  const params = [...values, id];
  if (whereStatusIn?.length) {
    sql += ` AND document_status IN (${whereStatusIn.map(() => '?').join(', ')})`;
    params.push(...whereStatusIn);
  }
  const [result] = await db.query(sql, params);
  return result.affectedRows;
}

function scopeClause(scope) {
  return scope.ownerId ? { sql: ' AND d.created_by = ?', params: [scope.ownerId] } : { sql: '', params: [] };
}

/**
 * @param {object} opts
 * @param {{ownerId?:number}} opts.scope restrict to one owner unless the user can read all
 */
export async function list({ scope, search, status, category, environment, sort = 'updated_at', order = 'desc', page = 1, pageSize = 10 }) {
  const where = ['d.deleted_at IS NULL'];
  const params = [];
  const s = scopeClause(scope);
  if (s.sql) {
    where.push('d.created_by = ?');
    params.push(...s.params);
  }
  if (search) {
    where.push('(d.document_name LIKE ? OR d.description LIKE ? OR CAST(d.id AS CHAR) = ? OR EXISTS (SELECT 1 FROM document_signers s2 WHERE s2.document_id = d.id AND (s2.recipient_email LIKE ? OR s2.recipient_name LIKE ?)))');
    const like = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    params.push(like, like, search, like, like);
  }
  if (status === 'sent') {
    where.push("d.document_status NOT IN ('draft')");
  } else if (status) {
    where.push('d.document_status = ?');
    params.push(status);
  }
  if (category) {
    where.push('d.category = ?');
    params.push(category);
  }
  if (environment) {
    where.push('d.zoho_environment = ?');
    params.push(environment);
  }
  const whereSql = where.join(' AND ');
  const sortSql = SORTABLE[sort] ?? SORTABLE.updated_at;
  const orderSql = String(order).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  const offset = (page - 1) * pageSize;

  const [countRow] = await query(`SELECT COUNT(*) AS total FROM documents d WHERE ${whereSql}`, params);
  const rows = await query(
    `SELECT d.id, d.document_name, d.description, d.category, d.document_status, d.zoho_environment,
            d.original_mime_type, d.created_at, d.updated_at, d.sent_at, d.completed_at, d.expires_at,
            d.signed_file_path IS NOT NULL AS has_signed_file,
            d.certificate_file_path IS NOT NULL AS has_certificate,
            u.name AS created_by_name,
            (SELECT COUNT(*) FROM document_signers s WHERE s.document_id = d.id) AS signer_count,
            (SELECT COUNT(*) FROM document_signers s WHERE s.document_id = d.id
               AND (s.action_status IN ('SIGNED','APPROVED') OR (s.action_type = 'VIEW' AND s.action_status = 'VIEWED'))) AS signed_count
       FROM documents d JOIN users u ON u.id = d.created_by
      WHERE ${whereSql}
      ORDER BY ${sortSql} ${orderSql}, d.id DESC
      LIMIT ? OFFSET ?`,
    [...params, pageSize, offset],
  );
  return { rows, total: Number(countRow.total) };
}

export async function stats(scope) {
  const s = scopeClause(scope);
  const rows = await query(
    `SELECT d.document_status AS status, COUNT(*) AS count
       FROM documents d WHERE d.deleted_at IS NULL ${s.sql}
      GROUP BY d.document_status`,
    s.params,
  );
  const byStatus = Object.fromEntries(DOCUMENT_STATUSES.map((st) => [st, 0]));
  for (const row of rows) byStatus[row.status] = Number(row.count);
  const total = Object.values(byStatus).reduce((a, b) => a + b, 0);
  return {
    total,
    draft: byStatus.draft,
    // Every document that has left draft (includes in-flight, finished and failed sends).
    sent_for_signature: total - byStatus.draft,
    awaiting_signature: byStatus.awaiting_signature + byStatus.sending,
    partially_signed: byStatus.partially_signed,
    completed: byStatus.completed,
    declined: byStatus.declined,
    expired: byStatus.expired,
    recalled: byStatus.recalled,
    failed: byStatus.failed,
  };
}

export async function categories(scope) {
  const s = scopeClause(scope);
  const rows = await query(
    `SELECT DISTINCT d.category FROM documents d
      WHERE d.deleted_at IS NULL AND d.category IS NOT NULL AND d.category <> '' ${s.sql}
      ORDER BY d.category`,
    s.params,
  );
  return rows.map((r) => r.category);
}

/** In-flight documents whose next scheduled sync is due. */
export async function findDueForSync(limit) {
  return query(
    `SELECT id FROM documents
      WHERE deleted_at IS NULL AND zoho_request_id IS NOT NULL
        AND document_status IN ('awaiting_signature','partially_signed')
        AND (next_sync_at IS NULL OR next_sync_at <= UTC_TIMESTAMP())
      ORDER BY COALESCE(next_sync_at, '1970-01-01') ASC
      LIMIT ?`,
    [limit],
  );
}

/** Completed documents whose signed PDF has not been stored yet. */
export async function findCompletedMissingFiles(limit, maxAttempts) {
  return query(
    `SELECT id FROM documents
      WHERE deleted_at IS NULL AND document_status = 'completed' AND zoho_request_id IS NOT NULL
        AND (signed_file_path IS NULL OR certificate_file_path IS NULL)
        AND file_fetch_attempts < ?
      ORDER BY updated_at ASC LIMIT ?`,
    [maxAttempts, limit],
  );
}

/** Documents stuck in "sending" (process crashed mid-send). */
export async function findStuckSending(olderThanMinutes) {
  return query(
    `SELECT id FROM documents
      WHERE deleted_at IS NULL AND document_status = 'sending'
        AND updated_at < UTC_TIMESTAMP() - INTERVAL ? MINUTE`,
    [olderThanMinutes],
  );
}
