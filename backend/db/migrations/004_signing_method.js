/**
 * How each signer signs: a normal Zoho electronic signature, or Aadhaar eSign
 * (OTP to the signer's Aadhaar-linked mobile via Zoho's eMudhra integration).
 */
export const up = [
  `ALTER TABLE document_signers
     ADD COLUMN signing_method ENUM('STANDARD','AADHAAR') NOT NULL DEFAULT 'STANDARD' AFTER verification_type`,
];

export const down = ['ALTER TABLE document_signers DROP COLUMN signing_method'];
