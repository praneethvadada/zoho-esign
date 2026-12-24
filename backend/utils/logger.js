import pino from 'pino';

const level = process.env.LOG_LEVEL || (process.env.NODE_ENV === 'test' ? 'silent' : 'info');

/**
 * Structured logger. Secrets are redacted wherever they could appear in a
 * logged object so tokens never end up in log files.
 */
export const logger = pino({
  level,
  base: { service: 'zoho-esign' },
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'headers.authorization',
      'headers.Authorization',
      '*.access_token',
      '*.refresh_token',
      '*.client_secret',
      '*.password',
      '*.verification_code',
      'access_token',
      'refresh_token',
      'client_secret',
      'password',
    ],
    censor: '[REDACTED]',
  },
});
