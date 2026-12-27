import { query } from '../db/pool.js';

const PUBLIC_COLUMNS = 'id, name, email, role, is_active, last_login_at, created_at';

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

/** For the People page (administrators). Never includes password hashes. */
export async function listAll() {
  const rows = await query(`SELECT ${PUBLIC_COLUMNS} FROM users ORDER BY is_active DESC, name ASC`);
  return rows.map((r) => ({ ...r, id: Number(r.id), is_active: Boolean(r.is_active) }));
}

export async function findPublicById(id) {
  const rows = await query(`SELECT ${PUBLIC_COLUMNS} FROM users WHERE id = ? LIMIT 1`, [id]);
  return rows[0] ? { ...rows[0], id: Number(rows[0].id), is_active: Boolean(rows[0].is_active) } : null;
}

/** Name and email of active users, so senders can pick colleagues as recipients. */
export async function directory() {
  return query('SELECT name, email FROM users WHERE is_active = 1 ORDER BY name ASC LIMIT 2000');
}

/** Which of these emails belong to an active account (they sign after logging in). */
export async function activeEmails(emails) {
  const list = [...new Set(emails.map((e) => String(e).toLowerCase()))];
  if (!list.length) return new Set();
  const rows = await query('SELECT email FROM users WHERE is_active = 1 AND email IN (?)', [list]);
  return new Set(rows.map((r) => r.email));
}

/** Passwordless accounts (email code only) store '!', which no password matches. */
export async function create({ name, email, role, passwordHash = '!', isActive = true }, db) {
  const result = await query('INSERT INTO users (name, email, password_hash, role, is_active) VALUES (?, ?, ?, ?, ?)', [
    name,
    String(email).toLowerCase(),
    passwordHash,
    role,
    isActive ? 1 : 0,
  ], db);
  return Number(result.insertId);
}

/** @param {{name?:string, role?:string, is_active?:boolean, passwordHash?:string}} patch */
export async function update(id, patch) {
  const columns = {
    name: patch.name,
    role: patch.role,
    is_active: patch.is_active === undefined ? undefined : patch.is_active ? 1 : 0,
    password_hash: patch.passwordHash,
  };
  const entries = Object.entries(columns).filter(([, value]) => value !== undefined);
  if (!entries.length) return;
  await query(`UPDATE users SET ${entries.map(([column]) => `${column} = ?`).join(', ')} WHERE id = ?`, [...entries.map(([, value]) => value), id]);
}
