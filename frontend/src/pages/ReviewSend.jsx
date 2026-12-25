import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { api, fieldErrors } from '../api/client.js';
import { Alert, ConfirmDialog, Spinner, WizardSteps } from '../components/ui.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { FIELD_TYPE_BY_KEY } from '../lib/fields.js';
import { ACTION_TYPE_LABELS, SIGNING_METHOD_LABELS, VERIFICATION_LABELS, formatBytes, todayPlus } from '../lib/format.js';
import { useDocument } from '../lib/useDocument.js';

export function ReviewSend() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { zoho } = useAuth();
  const { document, error, loading } = useDocument(id);
  const [settings, setSettings] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState(null);
  const [problems, setProblems] = useState([]);
  const [errors, setErrors] = useState({});

  useEffect(() => {
    if (!document || settings) return;
    setSettings({
      email_subject: document.email_subject || `Please sign: ${document.document_name}`,
      email_message: document.email_message || '',
      is_sequential: document.is_sequential,
      expiration_date: todayPlus(document.expiration_days || 15),
      email_reminders: document.email_reminders ?? true,
      reminder_period: document.reminder_period || 3,
    });
  }, [document, settings]);

  if (loading || (document && !settings)) return <Spinner />;
  if (error) return <Alert tone="danger" title="Could not load the document">{error.message}</Alert>;
  if (!document.capabilities.can_send) return <Navigate to={`/documents/${id}`} replace />;

  const set = (patch) => setSettings((s) => ({ ...s, ...patch }));
  const fieldCount = (signerId) => document.fields.filter((f) => f.signer_id === signerId);
  const testMode = zoho?.is_test_mode;

  async function send() {
    setSending(true);
    setSendError(null);
    setProblems([]);
    setErrors({});
    try {
      await api.post(`/documents/${id}/send-for-signature`, {
        ...settings,
        email_message: settings.email_message || undefined,
        reminder_period: settings.email_reminders ? Number(settings.reminder_period) : undefined,
      });
      toast.success('Sent for signature. Recipients will receive an email from Zoho Sign.');
      navigate(`/documents/${id}`);
    } catch (err) {
      setConfirming(false);
      setSendError(err.message);
      if (err.status === 422 && Array.isArray(err.details)) {
        setProblems(err.details.map((d) => d.message));
        setErrors(fieldErrors(err));
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="page page-narrow">
      <WizardSteps current={3} />
      <div className="page-header">
        <div>
          <h1>Review and send</h1>
          <p className="muted">Check the details below, then send the request through Zoho Sign.</p>
        </div>
      </div>

      {testMode ? (
        <Alert tone="warning" title="Test mode">
          This request goes through the Zoho Sign sandbox. The document is watermarked and is not legally binding.
        </Alert>
      ) : (
        <Alert tone="info" title="Live request">
          This creates a legally binding signature request and uses Zoho Sign credits.
        </Alert>
      )}

      {sendError && (
        <Alert tone="danger" title="The document was not sent">
          {problems.length ? (
            <ul className="problem-list">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          ) : (
            sendError
          )}
        </Alert>
      )}

      <section className="card">
        <div className="card-header">
          <h2>Document</h2>
        </div>
        <dl className="kv">
          <dt>Name</dt>
          <dd>{document.document_name}</dd>
          <dt>File</dt>
          <dd>
            {document.original_file_name} <span className="muted">({formatBytes(document.original_file_size)})</span>
          </dd>
          {document.category && (
            <>
              <dt>Category</dt>
              <dd>{document.category}</dd>
            </>
          )}
        </dl>
      </section>

      <section className="card">
        <div className="card-header">
          <h2>Recipients</h2>
          <Link to={`/documents/${id}/signers`} className="btn btn-ghost btn-sm">
            Edit
          </Link>
        </div>
        <p className="muted small">{settings.is_sequential ? 'Sequential: each recipient acts after the previous one.' : 'Parallel: all recipients receive the document at once.'}</p>
        {zoho?.embedded_signing && document.signers.some((s) => s.action_type === 'SIGN') && (
          <Alert tone={zoho.email_configured ? 'info' : 'danger'} title={zoho.email_configured ? 'Signers sign on this website' : 'Email is not set up'}>
            {zoho.email_configured
              ? 'Each signer gets an email from you with a personal link, and signs on this site. Zoho does not email them. Approvers and viewers still receive Zoho emails.'
              : 'Signers receive their signing link by email, so SMTP must be configured on the server before you can send.'}
          </Alert>
        )}
        <ol className="review-signers">
          {document.signers.map((s) => {
            const own = fieldCount(s.id);
            return (
              <li key={s.id}>
                {settings.is_sequential && <span className="order-badge">{s.signing_order}</span>}
                <div>
                  <strong>{s.recipient_name}</strong> <span className="muted">&lt;{s.recipient_email}&gt;</span>
                  <div className="muted small">
                    {ACTION_TYPE_LABELS[s.action_type]} · Verification: {VERIFICATION_LABELS[s.verification_type]}
                    {s.action_type === 'SIGN' && s.signing_method === 'AADHAAR' ? ` · ${SIGNING_METHOD_LABELS.AADHAAR}` : ''}
                    {s.designation ? ` · ${s.designation}` : ''}
                  </div>
                  {s.action_type !== 'VIEW' && (
                    <div className="small">
                      {own.length ? own.map((f) => FIELD_TYPE_BY_KEY[f.field_type].label).join(', ') : <span className="text-danger">No fields assigned</span>}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
        <Link to={`/documents/${id}/fields`} className="btn btn-ghost btn-sm">
          Edit fields
        </Link>
      </section>

      <form
        className="card stack"
        onSubmit={(e) => {
          e.preventDefault();
          setConfirming(true);
        }}
      >
        <h2>Email and settings</h2>
        <label className={`field ${errors.email_subject ? 'field-error' : ''}`}>
          <span className="field-label">Email subject *</span>
          <input value={settings.email_subject} maxLength={255} required onChange={(e) => set({ email_subject: e.target.value })} />
          <span className="hint">Zoho Sign uses this as the request title in its emails to recipients.</span>
          {errors.email_subject && <span className="field-message">{errors.email_subject}</span>}
        </label>
        <label className="field">
          <span className="field-label">Message to recipients</span>
          <textarea rows={3} maxLength={2000} value={settings.email_message} onChange={(e) => set({ email_message: e.target.value })} />
        </label>
        <div className="form-grid">
          <label className={`field ${errors.expiration_date ? 'field-error' : ''}`}>
            <span className="field-label">Expires on</span>
            <input type="date" min={todayPlus(1)} max={todayPlus(365)} value={settings.expiration_date} onChange={(e) => set({ expiration_date: e.target.value })} />
            {errors.expiration_date && <span className="field-message">{errors.expiration_date}</span>}
          </label>
          <div className="field">
            <span className="field-label">Signing order</span>
            <div className="segmented segmented-compact">
              <button type="button" className={settings.is_sequential ? 'active' : ''} onClick={() => set({ is_sequential: true })}>
                Sequential
              </button>
              <button type="button" className={!settings.is_sequential ? 'active' : ''} onClick={() => set({ is_sequential: false })}>
                Parallel
              </button>
            </div>
          </div>
        </div>
        <label className="checkbox-row">
          <input type="checkbox" checked={settings.email_reminders} onChange={(e) => set({ email_reminders: e.target.checked })} />
          Send automatic reminders to recipients who have not acted
        </label>
        {settings.email_reminders && (
          <label className={`field field-inline ${errors.reminder_period ? 'field-error' : ''}`}>
            <span className="field-label">Remind every</span>
            <input type="number" min={1} max={30} value={settings.reminder_period} onChange={(e) => set({ reminder_period: e.target.value })} />
            <span>day(s)</span>
          </label>
        )}

        <div className="form-actions">
          <Link to={`/documents/${id}/fields`} className="btn btn-ghost">
            ← Fields
          </Link>
          <button type="submit" className="btn btn-primary" disabled={sending || !zoho?.connected}>
            Send for signature
          </button>
        </div>
        {!zoho?.connected && <p className="hint text-right">Zoho Sign must be connected before documents can be sent.</p>}
      </form>

      <ConfirmDialog
        open={confirming}
        title="Send for signature?"
        confirmLabel={sending ? 'Sending to Zoho Sign…' : 'Send now'}
        busy={sending}
        onConfirm={send}
        onCancel={() => setConfirming(false)}
      >
        <p>
          Zoho Sign will email {document.signers.length} recipient{document.signers.length === 1 ? '' : 's'}
          {settings.is_sequential ? ', one after another' : ' at the same time'}. After sending you can no longer change the recipients or fields.
        </p>
        {testMode && <p className="muted small">Test mode: the document will be watermarked and is not legally binding.</p>}
      </ConfirmDialog>
    </div>
  );
}
