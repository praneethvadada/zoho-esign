/**
 * Signing on this website (Zoho embedded signing).
 *
 * documents.signing_mode records how a document was sent, so changing
 * ZOHO_SIGN_EMBEDDED_SIGNING later does not affect documents already out.
 *
 * Each embedded signer gets a personal link. Only a SHA-256 hash of its token
 * is used for lookups; the token itself is kept AES-256-GCM encrypted so the
 * same link can be re-sent in reminders.
 */
export const up = [
  `ALTER TABLE documents
     ADD COLUMN signing_mode ENUM('email','embedded') NOT NULL DEFAULT 'email' AFTER is_sequential`,
  `ALTER TABLE document_signers
     ADD COLUMN is_embedded TINYINT(1) NOT NULL DEFAULT 0 AFTER signing_method,
     ADD COLUMN signing_token_hash CHAR(64) NULL AFTER is_embedded,
     ADD COLUMN signing_token_encrypted TEXT NULL AFTER signing_token_hash,
     ADD COLUMN invited_at DATETIME NULL AFTER signing_token_encrypted,
     ADD COLUMN last_invited_at DATETIME NULL AFTER invited_at,
     ADD COLUMN invite_count INT UNSIGNED NOT NULL DEFAULT 0 AFTER last_invited_at,
     ADD COLUMN link_opened_at DATETIME NULL AFTER invite_count,
     ADD UNIQUE KEY uq_signers_token (signing_token_hash)`,
];

export const down = [
  `ALTER TABLE document_signers
     DROP INDEX uq_signers_token,
     DROP COLUMN link_opened_at,
     DROP COLUMN invite_count,
     DROP COLUMN last_invited_at,
     DROP COLUMN invited_at,
     DROP COLUMN signing_token_encrypted,
     DROP COLUMN signing_token_hash,
     DROP COLUMN is_embedded`,
  'ALTER TABLE documents DROP COLUMN signing_mode',
];
