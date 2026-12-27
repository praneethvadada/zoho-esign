import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api/client.js';
import { ActivityTimeline } from '../components/ActivityTimeline.jsx';
import { PdfViewer } from '../components/PdfPage.jsx';
import { Alert, ConfirmDialog, EnvironmentBadge, SignerStatusBadge, Spinner, StatusBadge } from '../components/ui.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { ACTION_TYPE_LABELS, SIGNING_METHOD_LABELS, VERIFICATION_LABELS, formatBytes, formatDate, timeAgo } from '../lib/format.js';
import { loadPdf } from '../lib/pdf.js';
import { useDocument } from '../lib/useDocument.js';

const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'recipients', label: 'Recipients' },
  { key: 'activity', label: 'Activity' },
  { key: 'preview', label: 'Preview' },
];
const IN_FLIGHT = ['awaiting_signature', 'partially_signed', 'sending'];

export function DocumentDetails() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const tab = TABS.some((t) => t.key === params.get('tab')) ? params.get('tab') : 'overview';
  const { document, error, loading, reload } = useDocument(id);
  const [activity, setActivity] = useState(null);
  const [busy, setBusy] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [recallReason, setRecallReason] = useState('');

  const loadActivity = useCallback(() => api.get(`/documents/${id}/activity`).then((r) => setActivity(r.data)).catch(() => {}), [id]);

  useEffect(() => {
    if (tab === 'activity' || tab === 'overview') loadActivity();
  }, [tab, loadActivity]);

  // While Zoho is collecting signatures, re-read local status periodically (cheap: no Zoho call).
  useEffect(() => {
    if (!document || !IN_FLIGHT.includes(document.document_status)) return undefined;
    const t = setInterval(() => {
      reload();
      loadActivity();
    }, 30_000);
    return () => clearInterval(t);
  }, [document, reload, loadActivity]);

  if (loading) return <Spinner />;
  if (error) {
    return (
      <div className="page">
        <Alert tone="danger" title={error.status === 404 ? 'Document not found' : 'Could not load the document'}>
          {error.status === 404 ? 'It may have been deleted, or you may not have access to it.' : error.message}
        </Alert>
        <Link to="/signing" className="btn btn-ghost">
          ← Back to documents
        </Link>
      </div>
    );
  }

  const caps = document.capabilities;
  const signers = document.signers;
  const actionable = signers.filter((s) => s.action_type !== 'VIEW');
  const done = actionable.filter((s) => ['SIGNED', 'APPROVED'].includes(s.action_status)).length;
  const progress = actionable.length ? Math.round((done / actionable.length) * 100) : 0;

  async function run(action, fn, success) {
    setBusy(action);
    try {
      await fn();
      if (success) toast.success(success);
      await reload();
      loadActivity();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(null);
      setDialog(null);
    }
  }

  const refresh = () =>
    run('refresh', async () => {
      const res = await api.get(`/documents/${id}/signing-status?refresh=true`);
      if (!res.data.refreshed) toast.info('Status was updated moments ago.');
    }, 'Status refreshed from Zoho Sign');

  const copyLink = (s) =>
    run(`copy-${s.id}`, async () => {
      const res = await api.post(`/documents/${id}/signers/${s.id}/signing-link`);
      try {
        await navigator.clipboard.writeText(res.data.url);
      } catch {
        // Some browsers refuse clipboard access after an await; let the user copy it by hand.
        window.prompt(`Signing link for ${s.recipient_name}. Share it only with them:`, res.data.url);
      }
    }, `Signing link copied. Share it only with ${s.recipient_name}.`);

  const resendLink = (s) =>
    run(
      `resend-${s.id}`,
      () => api.post(`/documents/${id}/signers/${s.id}/resend-link`),
      s.has_account ? `${s.recipient_name} has been reminded` : `Signing link emailed to ${s.recipient_name}`,
    );

  const editTarget = !signers.length ? 'signers' : !document.fields.length ? 'fields' : 'review';

  return (
    <div className="page">
      <nav className="breadcrumbs" aria-label="Breadcrumb">
        <Link to="/signing">Documents</Link> <span aria-hidden="true">/</span> <span>#{document.id}</span>
      </nav>
      <div className="page-header">
        <div>
          <h1 className="title-with-badges">
            {document.document_name}
            <StatusBadge status={document.document_status} />
            <EnvironmentBadge environment={document.zoho_environment} />
          </h1>
          <p className="muted">
            {document.category ? `${document.category} · ` : ''}Uploaded by {document.created_by_name} {timeAgo(document.created_at)}
          </p>
        </div>
        <div className="header-actions">
          {caps.can_edit && (
            <Link to={`/documents/${id}/${editTarget}`} className="btn btn-primary">
              {document.document_status === 'failed' ? 'Fix and resend' : 'Continue setup'}
            </Link>
          )}
          {caps.can_refresh && (
            <button type="button" className="btn btn-secondary" onClick={refresh} disabled={busy === 'refresh'}>
              {busy === 'refresh' && <Spinner inline label="Refreshing" />}
              Refresh status
            </button>
          )}
          {caps.can_remind && (
            <button type="button" className="btn btn-secondary" onClick={() => setDialog('remind')} disabled={Boolean(busy)}>
              Send reminder
            </button>
          )}
          {caps.can_recall && (
            <button type="button" className="btn btn-danger-ghost" onClick={() => setDialog('recall')} disabled={Boolean(busy)}>
              Recall
            </button>
          )}
          {caps.can_delete && (
            <button type="button" className="btn btn-danger-ghost" onClick={() => setDialog('delete')} disabled={Boolean(busy)}>
              Delete
            </button>
          )}
        </div>
      </div>

      {document.document_status === 'failed' && document.last_error && (
        <Alert tone="danger" title="Sending failed">
          {document.last_error}
        </Alert>
      )}
      {document.document_status === 'completed' && !caps.can_download_signed && (
        <Alert tone="info" title="Retrieving the signed copy">
          The document is complete. The signed PDF is being downloaded from Zoho Sign and will appear here shortly.
        </Alert>
      )}

      <div className="download-bar">
        <a className="btn btn-ghost btn-sm" href={`/api/documents/${id}/original`}>
          ↓ Original ({formatBytes(document.original_file_size)})
        </a>
        {caps.can_download_signed && (
          <a className="btn btn-success btn-sm" href={`/api/documents/${id}/signed`}>
            ↓ Signed document
          </a>
        )}
        {caps.can_download_certificate && (
          <a className="btn btn-ghost btn-sm" href={`/api/documents/${id}/certificate`}>
            ↓ Completion certificate
          </a>
        )}
      </div>

      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button
            type="button"
            role="tab"
            key={t.key}
            aria-selected={tab === t.key}
            className={`tab ${tab === t.key ? 'active' : ''}`}
            onClick={() => setParams(t.key === 'overview' ? {} : { tab: t.key }, { replace: true })}
          >
            {t.label}
            {t.key === 'recipients' && <span className="tab-count">{signers.length}</span>}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="grid-2">
          <section className="card">
            <h2>Signing progress</h2>
            {actionable.length ? (
              <>
                <div className="progress" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} aria-label="Signing progress">
                  <span style={{ width: `${progress}%` }} />
                </div>
                <p className="muted small">
                  {done} of {actionable.length} recipient(s) finished{document.is_sequential ? ' · sequential' : ' · parallel'}
                </p>
                <ul className="mini-signers">
                  {signers.map((s) => (
                    <li key={s.id}>
                      <span>
                        {document.is_sequential && <span className="order-badge order-badge-sm">{s.signing_order}</span>}
                        {s.recipient_name}
                      </span>
                      <SignerStatusBadge status={s.action_status} actionType={s.action_type} />
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="muted">No recipients yet.</p>
            )}
          </section>
          <section className="card">
            <h2>Details</h2>
            <dl className="kv">
              <dt>Document ID</dt>
              <dd className="mono">#{document.id}</dd>
              <dt>File</dt>
              <dd>{document.original_file_name}</dd>
              {document.description && (
                <>
                  <dt>Description</dt>
                  <dd>{document.description}</dd>
                </>
              )}
              <dt>Created</dt>
              <dd>{formatDate(document.created_at)}</dd>
              <dt>Sent</dt>
              <dd>{formatDate(document.sent_at)}</dd>
              {document.sent_at && (
                <>
                  <dt>Signing</dt>
                  <dd>{document.signing_mode === 'embedded' ? 'On this website (links emailed from this app)' : 'Through Zoho Sign emails'}</dd>
                </>
              )}
              <dt>Expires</dt>
              <dd>{formatDate(document.expires_at)}</dd>
              <dt>Completed</dt>
              <dd>{formatDate(document.completed_at)}</dd>
              <dt>Reminders</dt>
              <dd>{document.sent_at ? (document.email_reminders ? `Every ${document.reminder_period} day(s)` : 'Off') : '—'}</dd>
              <dt>Last synced</dt>
              <dd>{document.last_synced_at ? timeAgo(document.last_synced_at) : '—'}</dd>
              {document.zoho_request_status && (
                <>
                  <dt>Zoho status</dt>
                  <dd className="mono">{document.zoho_request_status}</dd>
                </>
              )}
            </dl>
          </section>
          <section className="card grid-span">
            <div className="card-header">
              <h2>Recent activity</h2>
              <Link to={`/documents/${id}/activity`} className="btn btn-ghost btn-sm">
                Full timeline
              </Link>
            </div>
            {activity ? <ActivityTimeline entries={activity.slice(0, 6)} /> : <Spinner />}
          </section>
        </div>
      )}

      {tab === 'recipients' && (
        <section className="card">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Recipient</th>
                  <th>Role</th>
                  <th>Verification</th>
                  <th>Status</th>
                  <th>Viewed</th>
                  <th>Signed</th>
                </tr>
              </thead>
              <tbody>
                {signers.map((s) => (
                  <tr key={s.id}>
                    <td>{document.is_sequential ? s.signing_order : 'Any'}</td>
                    <td>
                      <strong>{s.recipient_name}</strong>
                      <div className="cell-sub">
                        {s.recipient_email}
                        {s.designation ? ` · ${s.designation}` : ''}
                      </div>
                    </td>
                    <td>
                      {ACTION_TYPE_LABELS[s.action_type]}
                      {s.action_type === 'SIGN' && s.signing_method === 'AADHAAR' && <div className="cell-sub">{SIGNING_METHOD_LABELS.AADHAAR}</div>}
                    </td>
                    <td>{VERIFICATION_LABELS[s.verification_type]}</td>
                    <td>
                      <SignerStatusBadge status={s.action_status} actionType={s.action_type} />
                      {s.decline_reason && <div className="cell-sub text-danger">“{s.decline_reason}”</div>}
                      {s.is_embedded && (
                        <div className="cell-sub">
                          {s.has_account
                            ? s.invited_at
                              ? `Asked to sign in their account ${timeAgo(s.last_invited_at || s.invited_at)}`
                              : 'Signs in their account when it is their turn'
                            : s.invited_at
                              ? `Link emailed ${timeAgo(s.last_invited_at || s.invited_at)}`
                              : 'Link is emailed when it is their turn'}
                          {s.link_opened_at ? ` · opened ${timeAgo(s.link_opened_at)}` : ''}
                        </div>
                      )}
                      {s.is_embedded && s.has_signing_link && caps.can_remind && !['SIGNED', 'APPROVED', 'DECLINED'].includes(s.action_status) && (
                        <div className="signer-link-tools">
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => copyLink(s)} disabled={Boolean(busy)}>
                            Copy link
                          </button>
                          {s.invited_at && (
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => resendLink(s)} disabled={Boolean(busy)}>
                              {s.has_account ? 'Remind' : 'Resend link'}
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                    <td>{formatDate(s.viewed_at)}</td>
                    <td>{formatDate(s.signed_at || s.declined_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!signers.length && <p className="muted">No recipients yet.</p>}
          </div>
        </section>
      )}

      {tab === 'activity' && <section className="card">{activity ? <ActivityTimeline entries={activity} /> : <Spinner />}</section>}

      {tab === 'preview' && <PreviewTab document={document} />}

      <ConfirmDialog
        open={dialog === 'remind'}
        title="Send a reminder?"
        confirmLabel="Send reminder"
        busy={busy === 'remind'}
        onCancel={() => setDialog(null)}
        onConfirm={() => run('remind', () => api.post(`/documents/${id}/remind`), 'Reminder sent to pending recipients')}
      >
        <p>Zoho Sign will email the recipients who still need to act.</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={dialog === 'recall'}
        title="Recall this signing request?"
        confirmLabel="Recall request"
        tone="danger"
        busy={busy === 'recall'}
        onCancel={() => setDialog(null)}
        onConfirm={() => run('recall', () => api.post(`/documents/${id}/recall`, { reason: recallReason || undefined }), 'Signing request recalled')}
      >
        <p>Recipients will no longer be able to view or sign the document. This cannot be undone.</p>
        <label className="field">
          <span className="field-label">Reason (for the audit log)</span>
          <input value={recallReason} maxLength={500} onChange={(e) => setRecallReason(e.target.value)} />
        </label>
      </ConfirmDialog>

      <ConfirmDialog
        open={dialog === 'delete'}
        title="Delete this document?"
        confirmLabel="Delete"
        tone="danger"
        busy={busy === 'delete'}
        onCancel={() => setDialog(null)}
        onConfirm={async () => {
          setBusy('delete');
          try {
            await api.del(`/documents/${id}`);
            toast.success('Document deleted');
            navigate('/');
          } catch (err) {
            toast.error(err.message);
            setBusy(null);
            setDialog(null);
          }
        }}
      >
        <p>The document will be removed from your lists. Its audit history is kept.</p>
      </ConfirmDialog>
    </div>
  );
}

function PreviewTab({ document }) {
  const [which, setWhich] = useState(document.capabilities.can_download_signed && document.signed_mime_type !== 'application/zip' ? 'signed' : 'original');
  const [pdf, setPdf] = useState(null);
  const [error, setError] = useState(null);
  const isPdfOriginal = document.original_mime_type === 'application/pdf';
  const canPreview = which === 'signed' || isPdfOriginal;

  useEffect(() => {
    if (!canPreview) return undefined;
    let cancelled = false;
    setPdf(null);
    setError(null);
    loadPdf(`/api/documents/${document.id}/${which}?disposition=inline`)
      .then((p) => !cancelled && setPdf(p))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [document.id, which, canPreview]);

  return (
    <section className="card">
      {document.capabilities.can_download_signed && (
        <div className="segmented segmented-compact" style={{ marginBottom: 16 }}>
          <button type="button" className={which === 'original' ? 'active' : ''} onClick={() => setWhich('original')}>
            Original
          </button>
          <button type="button" className={which === 'signed' ? 'active' : ''} onClick={() => setWhich('signed')}>
            Signed
          </button>
        </div>
      )}
      {!canPreview ? (
        <Alert tone="info">Word documents cannot be previewed in the browser. Download the file to view it.</Alert>
      ) : error ? (
        <Alert tone="danger" title="Could not load the preview">{error}</Alert>
      ) : pdf ? (
        <PdfViewer pdf={pdf} />
      ) : (
        <Spinner label="Loading preview…" />
      )}
    </section>
  );
}
