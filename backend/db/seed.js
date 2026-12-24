/**
 * Seeds the first administrator from SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD.
 * There is deliberately no default password.
 */
import { closePool } from './pool.js';
import { upsertUser } from './createUser.js';

const email = process.env.SEED_ADMIN_EMAIL;
const password = process.env.SEED_ADMIN_PASSWORD;

if (!email || !password) {
  console.error('Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD (min 10 chars) to seed the first admin.');
  process.exit(1);
}

upsertUser({ email, password, name: process.env.SEED_ADMIN_NAME || 'Administrator', role: 'admin' })
  .then(() => console.log(`Admin ${email} is ready.`))
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => closePool());
