export const STATUS_META = {
  draft: { label: 'Draft', tone: 'neutral' },
  sending: { label: 'Sending…', tone: 'info' },
  awaiting_signature: { label: 'Awaiting signature', tone: 'info' },
  partially_signed: { label: 'Partially signed', tone: 'warning' },
  completed: { label: 'Completed', tone: 'success' },
  declined: { label: 'Declined', tone: 'danger' },
  expired: { label: 'Expired', tone: 'muted' },
  recalled: { label: 'Recalled', tone: 'muted' },
  failed: { label: 'Send failed', tone: 'danger' },
};

export const SIGNER_STATUS_META = {
  PENDING: { label: 'Not sent yet', tone: 'neutral' },
  UNOPENED: { label: 'Not opened', tone: 'neutral' },
  VIEWED: { label: 'Viewed', tone: 'info' },
  SIGNED: { label: 'Signed', tone: 'success' },
  APPROVED: { label: 'Approved', tone: 'success' },
  DECLINED: { label: 'Declined', tone: 'danger' },
};

export const ACTION_TYPE_LABELS = { SIGN: 'Signer', APPROVER: 'Approver', VIEW: 'Viewer (copy only)' };
export const VERIFICATION_LABELS = { NONE: 'None', EMAIL: 'Email code', SMS: 'SMS code', OFFLINE: 'Offline code' };
export const SIGNING_METHOD_LABELS = { STANDARD: 'Electronic signature', AADHAAR: 'Aadhaar eSign' };

export function formatDate(value, { withTime = true } = {}) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' });
}

export function timeAgo(value) {
  if (!value) return '';
  const seconds = Math.round((Date.now() - new Date(value).getTime()) / 1000);
  if (seconds < 45) return 'just now';
  const units = [
    ['year', 31536000],
    ['month', 2592000],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ];
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return rtf.format(-Math.round(seconds / size), unit);
  }
  return 'just now';
}

export function formatBytes(bytes) {
  if (!bytes && bytes !== 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function todayPlus(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}
