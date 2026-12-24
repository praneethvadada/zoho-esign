export class AppError extends Error {
  /**
   * @param {number} status HTTP status
   * @param {string} code machine-readable error code
   * @param {string} message safe to show to users
   * @param {object} [details]
   */
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message, details) => new AppError(400, 'BAD_REQUEST', message, details);
export const unauthorized = (message = 'Authentication required') => new AppError(401, 'UNAUTHORIZED', message);
export const forbidden = (message = 'You do not have permission to perform this action') =>
  new AppError(403, 'FORBIDDEN', message);
export const notFound = (message = 'Not found') => new AppError(404, 'NOT_FOUND', message);
export const conflict = (message, details) => new AppError(409, 'CONFLICT', message, details);
export const unprocessable = (message, details) => new AppError(422, 'VALIDATION_FAILED', message, details);
export const tooManyRequests = (message, details) => new AppError(429, 'TOO_MANY_REQUESTS', message, details);
export const serviceUnavailable = (message, code = 'SERVICE_UNAVAILABLE') => new AppError(503, code, message);

/** Error raised for any failed Zoho Sign API call. */
export class ZohoApiError extends Error {
  constructor({ message, httpStatus, zohoCode, operation, retryable = false, body }) {
    super(message);
    this.name = 'ZohoApiError';
    this.httpStatus = httpStatus;
    this.zohoCode = zohoCode;
    this.operation = operation;
    this.retryable = retryable;
    this.body = body;
  }
}

/** Raised when OAuth credentials are missing, revoked or invalid. */
export class ZohoAuthError extends Error {
  constructor(message, { reason } = {}) {
    super(message);
    this.name = 'ZohoAuthError';
    this.reason = reason;
  }
}
