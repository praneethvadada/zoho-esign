import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config/index.js';

/**
 * Local file storage for original and signed documents.
 *
 * - Files live under STORAGE_DIR, outside any static web root.
 * - Names are random UUIDs; user-supplied names are never used on disk.
 * - Files are written once (flag "wx"), atomically (temp file + rename) and
 *   made read-only, so a signed PDF cannot be overwritten through the app.
 *
 * Swap this module for S3/GCS by keeping the same function signatures.
 */

const AREAS = new Set(['originals', 'signed', 'certificates', 'people']);

function root() {
  return config.storageDir;
}

function resolveKey(key) {
  const full = path.resolve(root(), key);
  const base = path.resolve(root()) + path.sep;
  if (!full.startsWith(base)) throw new Error('Invalid storage key');
  return full;
}

export function buildKey(area, extension) {
  if (!AREAS.has(area)) throw new Error(`Unknown storage area "${area}"`);
  const now = new Date();
  const month = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const ext = extension.startsWith('.') ? extension : `.${extension}`;
  return `${area}/${month}/${crypto.randomUUID()}${ext}`;
}

/** Write a buffer to a new key. Never overwrites. Returns { key, size, sha256 }. */
export async function save(area, extension, buffer) {
  const key = buildKey(area, extension);
  const full = resolveKey(key);
  await fsp.mkdir(path.dirname(full), { recursive: true, mode: 0o750 });
  const tmp = `${full}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, buffer, { flag: 'wx', mode: 0o600 });
  try {
    // link() fails if the destination exists, which rename() would silently replace.
    await fsp.link(tmp, full);
  } finally {
    await fsp.rm(tmp, { force: true });
  }
  await fsp.chmod(full, 0o440);
  return {
    key,
    size: buffer.length,
    sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
  };
}

export async function readBuffer(key) {
  return fsp.readFile(resolveKey(key));
}

export function createReadStream(key) {
  return fs.createReadStream(resolveKey(key));
}

export async function exists(key) {
  try {
    await fsp.access(resolveKey(key));
    return true;
  } catch {
    return false;
  }
}

/** Removes a file. Only used to clean up originals of discarded drafts. */
export async function remove(key) {
  const full = resolveKey(key);
  await fsp.chmod(full, 0o600).catch(() => {});
  await fsp.rm(full, { force: true });
}

export async function hashFile(key) {
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    createReadStream(key).on('data', (chunk) => hash.update(chunk)).on('end', resolve).on('error', reject);
  });
  return hash.digest('hex');
}
