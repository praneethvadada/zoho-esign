import mysql from 'mysql2/promise';
import { config } from '../config/index.js';

let pool;

/** Where and as whom to connect: the Unix socket when configured, otherwise TCP. */
export function serverOptions() {
  const { socketPath, host, port, user, password } = config.db;
  return { ...(socketPath ? { socketPath } : { host, port }), user, password };
}

export function getPool() {
  if (!pool) {
    pool = mysql.createPool({
      ...serverOptions(),
      database: config.db.database,
      connectionLimit: config.db.connectionLimit,
      waitForConnections: true,
      timezone: 'Z',
      dateStrings: ['DATE'], // calendar dates stay 'YYYY-MM-DD'; timestamps are Date objects
      supportBigNumbers: true,
      charset: 'utf8mb4',
    });
    // Timestamps are stored and compared in UTC whatever the server's own time zone is.
    pool.on('connection', (conn) => conn.query("SET time_zone = '+00:00'"));
  }
  return pool;
}

/** Shorthand for pool.execute that returns rows only. */
export async function query(sql, params = [], db = getPool()) {
  const [rows] = await db.query(sql, params);
  return rows;
}

/**
 * Run fn inside a transaction on a dedicated connection. fn receives the
 * connection, which should be passed to every model call in the transaction.
 */
export async function withTransaction(fn) {
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

/**
 * Cross-process mutex using MySQL named locks. Returns fn's result, or
 * undefined (without running fn) if the lock is already held.
 */
export async function withNamedLock(name, fn, timeoutSeconds = 0) {
  const conn = await getPool().getConnection();
  try {
    const [[row]] = await conn.query('SELECT GET_LOCK(?, ?) AS acquired', [name, timeoutSeconds]);
    if (row.acquired !== 1) return undefined;
    try {
      return await fn();
    } finally {
      await conn.query('SELECT RELEASE_LOCK(?)', [name]).catch(() => {});
    }
  } finally {
    conn.release();
  }
}

export async function closePool() {
  if (pool) {
    const p = pool;
    pool = undefined;
    await p.end();
  }
}
