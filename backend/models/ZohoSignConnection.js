import { getPool, query, withTransaction } from '../db/pool.js';

export async function findActive(db = getPool()) {
  const rows = await query(
    `SELECT * FROM zoho_sign_connections WHERE connection_status IN ('connected','error')
      ORDER BY id DESC LIMIT 1`,
    [],
    db,
  );
  return rows[0] ?? null;
}

/** Store a new connection and retire any previous one atomically. */
export async function createConnection({ encryptedRefreshToken, dataCenter, accountsServer, environment, scopes, connectedBy, accountId = null }) {
  return withTransaction(async (conn) => {
    await conn.query(
      `UPDATE zoho_sign_connections SET connection_status = 'disconnected'
        WHERE connection_status IN ('connected','error')`,
    );
    const [res] = await conn.query(
      `INSERT INTO zoho_sign_connections
        (account_id, encrypted_refresh_token, data_center, accounts_server, environment, scopes, connection_status, connected_by, last_verified_at)
       VALUES (?, ?, ?, ?, ?, ?, 'connected', ?, UTC_TIMESTAMP())`,
      [accountId, encryptedRefreshToken, dataCenter, accountsServer, environment, scopes, connectedBy],
    );
    return res.insertId;
  });
}

export async function markStatus(id, status, lastError = null) {
  await query(
    `UPDATE zoho_sign_connections SET connection_status = ?, last_error = ?,
            last_verified_at = IF(? = 'connected', UTC_TIMESTAMP(), last_verified_at)
      WHERE id = ?`,
    [status, lastError ? String(lastError).slice(0, 1000) : null, status, id],
  );
}

export async function disconnectAll() {
  await query(`UPDATE zoho_sign_connections SET connection_status = 'disconnected' WHERE connection_status IN ('connected','error')`);
}
