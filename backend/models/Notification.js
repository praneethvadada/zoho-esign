import { query } from '../db/pool.js';

export async function create({ userId, documentId = null, type, title, message, link = null }) {
  await query(
    `INSERT INTO notifications (user_id, document_id, type, title, message, link) VALUES (?, ?, ?, ?, ?, ?)`,
    [userId, documentId, type, String(title).slice(0, 255), String(message).slice(0, 1000), link],
  );
}

export async function listForUser(userId, { limit = 30, unreadOnly = false } = {}) {
  const rows = await query(
    `SELECT id, document_id, type, title, message, link, is_read, created_at FROM notifications
      WHERE user_id = ? ${unreadOnly ? 'AND is_read = 0' : ''}
      ORDER BY created_at DESC, id DESC LIMIT ?`,
    [userId, limit],
  );
  return rows.map((r) => ({ ...r, is_read: Boolean(r.is_read) }));
}

export async function unreadCount(userId) {
  const [row] = await query('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND is_read = 0', [userId]);
  return Number(row.c);
}

export async function markRead(userId, id) {
  await query('UPDATE notifications SET is_read = 1, read_at = UTC_TIMESTAMP() WHERE id = ? AND user_id = ?', [id, userId]);
}

export async function markAllRead(userId) {
  await query('UPDATE notifications SET is_read = 1, read_at = UTC_TIMESTAMP() WHERE user_id = ? AND is_read = 0', [userId]);
}
