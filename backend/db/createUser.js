/**
 * Create or update a user from the command line.
 *   npm run user:create -- --email a@b.com --name "Ann" --role sender --password '...'
 * If --password is omitted, a random one is generated and printed once.
 */
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { ROLES } from '../config/permissions.js';
import { hashPassword, randomToken } from '../services/crypto.service.js';
import { closePool, query } from './pool.js';

export async function upsertUser({ email, name, role, password }) {
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('A valid --email is required');
  if (!ROLES.includes(role)) throw new Error(`--role must be one of ${ROLES.join(', ')}`);
  if (password.length < 10) throw new Error('Password must be at least 10 characters');
  const hash = await hashPassword(password);
  await query(
    `INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name), password_hash = VALUES(password_hash), role = VALUES(role), is_active = 1`,
    [name || email, email.toLowerCase(), hash, role],
  );
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      email: { type: 'string' },
      name: { type: 'string' },
      role: { type: 'string', default: 'sender' },
      password: { type: 'string' },
    },
  });
  const generated = !values.password;
  const password = values.password || randomToken(12);
  upsertUser({ ...values, password })
    .then(() => {
      console.log(`User ${values.email} saved with role ${values.role}.`);
      if (generated) console.log(`Generated password (shown once): ${password}`);
    })
    .catch((err) => {
      console.error(err.message);
      process.exitCode = 1;
    })
    .finally(() => closePool());
}
