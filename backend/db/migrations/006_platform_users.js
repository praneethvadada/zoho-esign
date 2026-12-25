/**
 * Platform users who sign inside their account.
 * - users.role gains 'employee': can log in to see and sign their own documents, nothing else.
 * - document_signers gets an index on recipient_email, used to find a logged-in user's documents.
 */
export const up = [
  `ALTER TABLE users MODIFY role ENUM('admin','sender','viewer','employee') NOT NULL DEFAULT 'sender'`,
  `ALTER TABLE document_signers ADD KEY idx_signers_email (recipient_email)`,
];

export const down = [
  `ALTER TABLE document_signers DROP KEY idx_signers_email`,
  // 'viewer' may read every document, so former employees are also switched off.
  `UPDATE users SET role = 'viewer', is_active = 0 WHERE role = 'employee'`,
  `ALTER TABLE users MODIFY role ENUM('admin','sender','viewer') NOT NULL DEFAULT 'sender'`,
];
