import multer from 'multer';
import { config } from '../config/index.js';
import { badRequest } from '../utils/errors.js';
import { ALLOWED_TYPES, isEncryptedPdf, sanitizeFileName, sniffFileType, typeFromExtension } from '../utils/fileType.js';

const ALLOWED_MIMES = new Set([
  ...Object.values(ALLOWED_TYPES).map((t) => t.mime),
  // Some browsers send a generic type for Office files.
  'application/octet-stream',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: config.uploads.maxFileSizeMb * 1024 * 1024,
    files: config.uploads.maxFiles,
    fields: 50,
    fieldSize: 64 * 1024,
  },
  fileFilter(_req, file, cb) {
    const type = typeFromExtension(file.originalname);
    if (!type) return cb(badRequest(`"${sanitizeFileName(file.originalname)}" is not a PDF, DOC or DOCX file`));
    if (!ALLOWED_MIMES.has(file.mimetype)) {
      return cb(badRequest(`"${sanitizeFileName(file.originalname)}" has an unsupported content type (${file.mimetype})`));
    }
    return cb(null, true);
  },
});

/** Parse multipart uploads (field name "files"), then verify each file's real content. */
export function documentUpload(req, res, next) {
  upload.array('files', config.uploads.maxFiles)(req, res, (err) => {
    if (err) return next(err);
    if (!req.files?.length) return next(badRequest('Attach at least one file in the "files" field'));
    for (const file of req.files) {
      const name = sanitizeFileName(file.originalname);
      const claimed = typeFromExtension(file.originalname);
      const actual = sniffFileType(file.buffer);
      if (actual !== claimed) {
        return next(badRequest(`"${name}" does not look like a valid ${claimed.toUpperCase()} file`));
      }
      if (actual === 'pdf' && isEncryptedPdf(file.buffer)) {
        return next(badRequest(`"${name}" is password-protected. Remove the password and upload it again.`));
      }
      file.detectedType = actual;
      file.detectedMime = ALLOWED_TYPES[actual].mime;
      file.safeName = name;
    }
    return next();
  });
}
