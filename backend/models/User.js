import { query } from '../db/pool.js';

export async function findByEmail(email) {
  const rows = await query('SELECT * FROM users WHERE email = ? LIMIT 1', [String(email).toLowerCase()]);
  return rows[0] ?? null;
}

export async function findById(id) {
  const rows = await query('SELECT id, name, email, role, is_active FROM users WHERE id = ? LIMIT 1', [id]);
  return rows[0] ?? null;
}

export async function touchLogin(id) {
  await query('UPDATE users SET last_login_at = UTC_TIMESTAMP() WHERE id = ?', [id]);
}

export function toPublic(user) {
  return { id: Number(user.id), name: user.name, email: user.email, role: user.role };
}
