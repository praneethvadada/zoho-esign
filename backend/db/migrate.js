/**
 * Minimal migration runner.
 *   node db/migrate.js up     apply pending migrations
 *   node db/migrate.js down   roll back the most recent migration
 *
 * Each file in db/migrations exports `up` and `down` arrays of SQL statements.
 * MySQL DDL auto-commits, so each migration is applied statement by statement
 * and recorded only after all of its statements succeed.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mysql from 'mysql2/promise';
import { config } from '../config/index.js';
import { seedDefaults } from './defaults.js';
import { closePool, getPool, serverOptions } from './pool.js';

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

async function ensureDatabase() {
  const conn = await mysql.createConnection(serverOptions());
  try {
    const name = config.db.database.replace(/`/g, '');
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  } finally {
    await conn.end();
  }
}

async function loadMigrations() {
  const files = (await fs.readdir(migrationsDir)).filter((f) => /^\d+_.+\.js$/.test(f)).sort();
  return Promise.all(
    files.map(async (file) => ({ version: file.replace(/\.js$/, ''), ...(await import(pathToFileURL(path.join(migrationsDir, file)))) })),
  );
}

export async function migrateUp({ log = console.log } = {}) {
  await ensureDatabase();
  const pool = getPool();
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version VARCHAR(191) NOT NULL PRIMARY KEY,
    applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  const [rows] = await pool.query('SELECT version FROM schema_migrations');
  const applied = new Set(rows.map((r) => r.version));
  const pending = (await loadMigrations()).filter((m) => !applied.has(m.version));
  for (const migration of pending) {
    log(`Applying ${migration.version}`);
    for (const statement of migration.up) await pool.query(statement);
    await pool.query('INSERT INTO schema_migrations (version) VALUES (?)', [migration.version]);
  }
  if (!pending.length) log('No pending migrations');
  await seedDefaults(); // adds only what is missing
  return pending.map((m) => m.version);
}

export async function migrateDown({ log = console.log } = {}) {
  const pool = getPool();
  const [rows] = await pool.query('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1');
  if (!rows.length) {
    log('Nothing to roll back');
    return null;
  }
  const version = rows[0].version;
  const migration = (await loadMigrations()).find((m) => m.version === version);
  if (!migration) throw new Error(`Migration file for ${version} not found`);
  log(`Rolling back ${version}`);
  for (const statement of migration.down) await pool.query(statement);
  await pool.query('DELETE FROM schema_migrations WHERE version = ?', [version]);
  return version;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const command = process.argv[2] || 'up';
  const run = command === 'down' ? migrateDown : migrateUp;
  run()
    .then(() => closePool())
    .catch(async (err) => {
      console.error(err.message);
      await closePool();
      process.exit(1);
    });
}
