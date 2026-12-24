import { getPool, query } from '../db/pool.js';

export const FIELD_TYPES = Object.freeze(['SIGNATURE', 'INITIALS', 'FULL_NAME', 'EMAIL', 'DATE', 'TEXT', 'CHECKBOX']);

export async function listByDocument(documentId, db = getPool()) {
  const rows = await query(
    `SELECT * FROM document_signature_fields WHERE document_id = ? ORDER BY id ASC`,
    [documentId],
    db,
  );
  return rows.map((r) => ({
    ...r,
    required: Boolean(r.required),
    field_position: typeof r.field_position === 'string' ? JSON.parse(r.field_position) : r.field_position,
  }));
}

/** Replace all fields of a draft document. Must run inside a transaction. */
export async function replaceAll(documentId, fields, conn) {
  await conn.query('DELETE FROM document_signature_fields WHERE document_id = ?', [documentId]);
  for (const f of fields) {
    await conn.query(
      `INSERT INTO document_signature_fields
        (document_id, signer_id, field_type, field_label, field_position, required, default_value)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        documentId,
        f.signer_id,
        f.field_type,
        f.field_label || null,
        JSON.stringify(f.field_position),
        f.required ? 1 : 0,
        f.default_value ?? null,
      ],
    );
  }
}
