import { getPool, query } from '../db/pool.js';

/** Small helpers for the HR tables. Table and column names always come from code, never from a request. */
const ident = (name) => {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`Unsafe SQL identifier "${name}"`);
  return `\`${name}\``;
};
const toDb = (v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v !== null && typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v);

export async function insert(table, row, db = getPool()) {
  const entries = Object.entries(row).filter(([, v]) => v !== undefined);
  const result = await query(
    `INSERT INTO ${ident(table)} (${entries.map(([k]) => ident(k)).join(', ')}) VALUES (${entries.map(() => '?').join(', ')})`,
    entries.map(([, v]) => toDb(v)),
    db,
  );
  return Number(result.insertId);
}

export async function updateRow(table, id, patch, db = getPool()) {
  const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
  if (!entries.length) return 0;
  const result = await query(`UPDATE ${ident(table)} SET ${entries.map(([k]) => `${ident(k)} = ?`).join(', ')} WHERE id = ?`, [...entries.map(([, v]) => toDb(v)), id], db);
  return result.affectedRows;
}

export async function findRow(table, id, db = getPool(), { lock = false } = {}) {
  const rows = await query(`SELECT * FROM ${ident(table)} WHERE id = ?${lock ? ' FOR UPDATE' : ''}`, [id], db);
  return rows[0] ?? null;
}

export async function first(sql, params = [], db = getPool()) {
  return (await query(sql, params, db))[0] ?? null;
}

export const likePattern = (text) => `%${String(text).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
