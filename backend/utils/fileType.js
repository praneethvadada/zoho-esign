/**
 * Content sniffing for uploads. Extension and client-sent MIME type are
 * trivially spoofed, so the bytes themselves must match the claimed type.
 */

export const ALLOWED_TYPES = Object.freeze({
  pdf: { mime: 'application/pdf', extensions: ['.pdf'] },
  docx: {
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    extensions: ['.docx'],
  },
  doc: { mime: 'application/msword', extensions: ['.doc'] },
});

const PDF_MAGIC = Buffer.from('%PDF-');
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

/** Detect the real type of a buffer. Returns 'pdf' | 'docx' | 'doc' | null. */
export function sniffFileType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) return null;
  // PDF spec allows junk before the header within the first 1024 bytes.
  if (buffer.subarray(0, 1024).includes(PDF_MAGIC)) return 'pdf';
  if (buffer.subarray(0, 4).equals(ZIP_MAGIC)) {
    // A DOCX is a ZIP whose entries include word/document.xml. Entry names are
    // stored uncompressed in local headers and the central directory.
    return buffer.includes(Buffer.from('word/document.xml')) ? 'docx' : null;
  }
  if (buffer.subarray(0, 8).equals(OLE_MAGIC)) return 'doc';
  return null;
}

/** PDFs with an /Encrypt dictionary are password-protected; Zoho cannot place fields on them. */
export function isEncryptedPdf(buffer) {
  return /\/Encrypt\s/.test(buffer.toString('latin1'));
}

export function typeFromExtension(filename) {
  const lower = String(filename).toLowerCase();
  for (const [type, def] of Object.entries(ALLOWED_TYPES)) {
    if (def.extensions.some((ext) => lower.endsWith(ext))) return type;
  }
  return null;
}

/** Strip any path components and characters that are unsafe in headers or file systems. */
export function sanitizeFileName(name) {
  const base = String(name ?? 'document')
    .split(/[\\/]/)
    .pop()
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '')
    .trim();
  return (base || 'document').slice(0, 200);
}
