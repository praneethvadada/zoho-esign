import { query } from '../db/pool.js';

/**
 * Insert an event unless an identical body was already received.
 * @returns {Promise<number|null>} new id, or null for a duplicate
 */
export async function insertIfNew(event) {
  const result = await query(
    `INSERT IGNORE INTO zoho_webhook_events
      (event_hash, zoho_request_id, operation_type, action_id, performed_by_email, performed_at, payload)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      event.hash,
      event.requestId,
      event.operationType,
      event.actionId,
      event.performedByEmail,
      event.performedAt,
      JSON.stringify(event.payload),
    ],
  );
  return result.affectedRows ? result.insertId : null;
}

export async function markProcessed(id, status, error = null) {
  await query(
    `UPDATE zoho_webhook_events SET processing_status = ?, error = ?, processed_at = UTC_TIMESTAMP(3) WHERE id = ?`,
    [status, error ? String(error).slice(0, 1000) : null, id],
  );
}

export async function lastReceivedAt() {
  const [row] = await query('SELECT MAX(received_at) AS at FROM zoho_webhook_events');
  return row?.at ?? null;
}
