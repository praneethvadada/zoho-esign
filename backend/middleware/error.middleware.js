import multer from 'multer';
import { ZodError } from 'zod';
import { config } from '../config/index.js';
import { AppError, ZohoApiError, ZohoAuthError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export function notFoundHandler(req, res) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: `No route for ${req.method} ${req.path}` } });
}

// Express recognises error handlers by their four-argument signature.
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, _next) {
  if (err instanceof AppError) {
    if (err.status >= 500) logger.error({ err, path: req.path }, err.message);
    return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
  }
  if (err instanceof ZodError) {
    return res.status(422).json({
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Some fields are invalid',
        details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
    });
  }
  if (err instanceof multer.MulterError) {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? `Each file must be ${config.uploads.maxFileSizeMb} MB or smaller`
        : err.code === 'LIMIT_FILE_COUNT'
          ? `You can upload at most ${config.uploads.maxFiles} files at once`
          : err.message;
    return res.status(status).json({ error: { code: err.code, message } });
  }
  if (err instanceof ZohoAuthError) {
    logger.warn({ reason: err.reason }, err.message);
    return res.status(503).json({ error: { code: 'ZOHO_NOT_CONNECTED', message: err.message } });
  }
  if (err instanceof ZohoApiError) {
    logger.error({ operation: err.operation, httpStatus: err.httpStatus, zohoCode: err.zohoCode }, err.message);
    return res.status(502).json({
      error: { code: 'ZOHO_API_ERROR', message: `Zoho Sign: ${err.message}`, details: { operation: err.operation, zohoCode: err.zohoCode } },
    });
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' } });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'BAD_JSON', message: 'Request body is not valid JSON' } });
  }
  logger.error({ err, path: req.path, method: req.method }, 'Unhandled error');
  return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' } });
}
