import { useEffect, useRef } from 'react';
import { SIGNER_STATUS_META, STATUS_META } from '../lib/format.js';

export function StatusBadge({ status }) {
  const meta = STATUS_META[status] ?? { label: status, tone: 'neutral' };
  return (
    <span className={`badge badge-${meta.tone}`}>
      <span className="badge-dot" aria-hidden="true" />
      {meta.label}
    </span>
  );
}

export function SignerStatusBadge({ status, actionType }) {
  const meta = SIGNER_STATUS_META[status] ?? { label: status, tone: 'neutral' };
  const label = actionType === 'VIEW' && status === 'VIEWED' ? 'Viewed (done)' : meta.label;
  return <span className={`badge badge-${meta.tone}`}>{label}</span>;
}

export function EnvironmentBadge({ environment }) {
  if (!environment) return null;
  return environment === 'sandbox' ? (
    <span className="badge badge-test" title="Sent through the Zoho Sign sandbox: watermarked and not legally binding">
      Test
    </span>
  ) : (
    <span className="badge badge-live" title="Legally binding production request">
      Live
    </span>
  );
}

export function Spinner({ label = 'Loading…', inline = false }) {
  return (
    <span className={inline ? 'spinner-inline' : 'spinner-block'} role="status">
      <span className="spinner" aria-hidden="true" />
      <span className={inline ? 'sr-only' : 'spinner-label'}>{label}</span>
    </span>
  );
}

export function EmptyState({ title, children, action }) {
  return (
    <div className="empty-state">
      <div className="empty-icon" aria-hidden="true">
        <svg viewBox="0 0 48 48" width="40" height="40" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M14 6h14l10 10v26H14z" strokeLinejoin="round" />
          <path d="M28 6v10h10M19 27h14M19 33h9" strokeLinecap="round" />
        </svg>
      </div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function Alert({ tone = 'info', title, children, action }) {
  return (
    <div className={`alert alert-${tone}`} role={tone === 'danger' ? 'alert' : undefined}>
      <div>
        {title && <strong className="alert-title">{title}</strong>}
        {children && <div>{children}</div>}
      </div>
      {action}
    </div>
  );
}

/**
 * Accessible confirmation dialog built on <dialog>. Focus is trapped by the
 * browser; Escape cancels.
 */
export function ConfirmDialog({ open, title, children, confirmLabel = 'Confirm', tone = 'primary', busy = false, onConfirm, onCancel }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="dialog"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          onConfirm();
        }}
      >
        <h2 className="dialog-title">{title}</h2>
        <div className="dialog-body">{children}</div>
        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className={`btn btn-${tone}`} disabled={busy} autoFocus>
            {busy ? <Spinner inline label="Working" /> : null}
            {confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function Pagination({ page, totalPages, total, pageSize, onPage, onPageSize }) {
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  return (
    <div className="pagination">
      <span className="muted">
        {from}–{to} of {total}
      </span>
      <div className="pagination-controls">
        <label className="inline-label">
          Rows
          <select value={pageSize} onChange={(e) => onPageSize(Number(e.target.value))}>
            {[10, 25, 50].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn btn-ghost btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          ‹ Prev
        </button>
        <span className="page-indicator">
          Page {page} of {totalPages}
        </span>
        <button type="button" className="btn btn-ghost btn-sm" disabled={page >= totalPages} onClick={() => onPage(page + 1)}>
          Next ›
        </button>
      </div>
    </div>
  );
}

const STEPS = ['Upload', 'Recipients', 'Fields', 'Review & send'];

export function WizardSteps({ current }) {
  return (
    <ol className="wizard-steps" aria-label="Progress">
      {STEPS.map((label, i) => {
        const state = i < current ? 'done' : i === current ? 'current' : 'todo';
        return (
          <li key={label} className={`wizard-step wizard-step-${state}`} aria-current={state === 'current' ? 'step' : undefined}>
            <span className="wizard-step-index">{state === 'done' ? '✓' : i + 1}</span>
            <span>{label}</span>
          </li>
        );
      })}
    </ol>
  );
}
