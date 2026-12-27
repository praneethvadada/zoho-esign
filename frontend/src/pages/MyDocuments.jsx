import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api/client.js';
import { Alert, EmptyState, Spinner } from '../components/ui.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { formatDate } from '../lib/format.js';
import { Card, Table, day, useLoad } from '../components/kit.jsx';
import { MY_DOCUMENTS_CHANGED, rememberSigningReturn, useSigningFinished } from '../lib/signing.js';

/**
 * My documents: everything sent to the logged-in user's email for signature,
 * signed right here inside the platform. Nothing on this page names the
 * signing provider.
 */
const STATE_META = {
  ready: { label: 'Waiting for you', tone: 'warning' },
  waiting: { label: 'Others sign first', tone: 'neutral' },
  signed: { label: 'You signed', tone: 'info' },
  completed: { label: 'Completed', tone: 'success' },
  declined: { label: 'Declined', tone: 'danger' },
  expired: { label: 'Expired', tone: 'muted' },
  recalled: { label: 'Withdrawn', tone: 'muted' },
  by_email: { label: 'Sent to your email', tone: 'info' },
  unavailable: { label: 'Not available', tone: 'muted' },
};

const RESULT_TEXT = {
  signed: (name) => `Thank you. Your signature on “${name}” has been recorded.`,
  completed: (name) => `Thank you. “${name}” is now signed by everyone.`,
  declined: (name) => `You declined to sign “${name}”. The sender has been told.`,
  later: (name) => `No problem. “${name}” stays here until you sign it.`,
};

function StateBadge({ state }) {
  const meta = STATE_META[state] ?? { label: state, tone: 'neutral' };
  return <span className={`badge badge-${meta.tone}`}>{meta.label}</span>;
}

function StateHint({ item }) {
  switch (item.state) {
    case 'waiting':
      return 'You will be notified when it is your turn.';
    case 'signed':
      return 'Waiting for the others to sign.';
    case 'by_email':
      return item.action_type === 'SIGN' ? 'Use the email you received to sign this one.' : 'Use the email you received to review this one.';
    case 'completed':
      return item.completed_at ? `Completed ${formatDate(item.completed_at, { withTime: false })}` : null;
    default:
      return null;
  }
}

export function MyDocuments() {
  const { user } = useAuth();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [items, setItems] = useState(null);
  const [error, setError] = useState(null);
  const [signing, setSigning] = useState(null); // { item, url }
  const [starting, setStarting] = useState(null); // signer_id being opened
  const [outcome, setOutcome] = useState(null); // { tone, text }
  const highlight = Number(params.get('open')) || null;
  const highlighted = useRef(null);

  const load = useCallback(async () => {
    try {
      const res = await api.get('/me/signing');
      setItems(res.data);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);

  /** After signing: pull the latest status of one item, then show the outcome. */
  const finish = useCallback(
    async (signerId, result) => {
      setSigning(null);
      let name = items?.find((i) => i.signer_id === signerId)?.document_name;
      try {
        const res = await api.post(`/me/signing/${signerId}/refresh`);
        name = res.data.document_name;
      } catch {
        /* the list reload below still shows the latest we have */
      }
      if (name && RESULT_TEXT[result]) setOutcome({ tone: result === 'declined' ? 'warning' : 'success', text: RESULT_TEXT[result](name) });
      await load();
      window.dispatchEvent(new Event(MY_DOCUMENTS_CHANGED));
    },
    [items, load],
  );

  // First load, or coming back from signing in the full window (?signer=…&result=…).
  useEffect(() => {
    const signer = Number(params.get('signer'));
    const result = params.get('result');
    if (signer && result) {
      setParams({}, { replace: true });
      finish(signer, result);
    } else {
      load();
    }
    // Only on first render: the query string is consumed once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (items && highlighted.current) highlighted.current.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [items]);

  useSigningFinished((result) => signing && finish(signing.item.signer_id, result));

  async function openSigning(item, { fullWindow = false } = {}) {
    setStarting(item.signer_id);
    setOutcome(null);
    try {
      const res = await api.post(`/me/signing/${item.signer_id}/session`);
      rememberSigningReturn({ path: `/my-documents?signer=${item.signer_id}` });
      if (fullWindow) {
        window.location.assign(res.data.sign_url);
        return;
      }
      setSigning({ item, url: res.data.sign_url });
    } catch (err) {
      toast.error(err.status === 409 ? 'This document cannot be signed right now. The list has been refreshed.' : err.message);
      if (err.status === 409) load();
    } finally {
      setStarting(null);
    }
  }

  if (signing) {
    const { item, url } = signing;
    return (
      <div className="in-app-signing">
        <div className="in-app-signing-bar">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSigning(null)}>
            ← My documents
          </button>
          <strong className="in-app-signing-title">{item.document_name}</strong>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => openSigning(item, { fullWindow: true })} disabled={starting === item.signer_id}>
            Page not loading? Open it in this window
          </button>
        </div>
        {item.signing_method === 'aadhaar' && (
          <p className="in-app-signing-note">
            You sign with <strong>Aadhaar eSign</strong>: have the mobile number linked to your Aadhaar ready for the OTP.
          </p>
        )}
        <iframe title={`Sign ${item.document_name}`} src={url} className="signing-frame signing-frame-inline" referrerPolicy="no-referrer" />
      </div>
    );
  }

  const toSign = items?.filter((i) => i.state === 'ready') ?? [];
  const firstName = user.name.split(' ')[0];

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>My documents</h1>
          <p className="muted">Documents you have been asked to sign. You sign them right here.</p>
        </div>
      </div>

      {outcome && (
        <Alert tone={outcome.tone} action={<button type="button" className="link-btn" onClick={() => setOutcome(null)}>Dismiss</button>}>
          {outcome.text}
        </Alert>
      )}
      {error && <Alert tone="danger">{error.message}</Alert>}

      {!items ? (
        <Spinner label="Loading your documents…" />
      ) : (
        <>
          <section className="card">
            <div className="card-header">
              <h2>Waiting for your signature</h2>
              {toSign.length > 0 && <span className="badge badge-warning">{toSign.length}</span>}
            </div>
            {toSign.length === 0 ? (
              <p className="muted my-docs-empty">Nothing to sign right now, {firstName}. New requests appear here and in your notifications.</p>
            ) : (
              <ul className="sign-list">
                {toSign.map((item) => (
                  <li key={item.signer_id} ref={item.signer_id === highlight ? highlighted : undefined} className={`sign-item ${item.signer_id === highlight ? 'sign-item-highlight' : ''}`}>
                    <div className="sign-item-main">
                      <strong className="sign-item-title">{item.document_name}</strong>
                      <span className="muted small">
                        From {item.sender_name}
                        {item.sent_at && ` · Sent ${formatDate(item.sent_at, { withTime: false })}`}
                        {item.expires_at && ` · Sign by ${formatDate(item.expires_at, { withTime: false })}`}
                      </span>
                      {item.signing_method === 'aadhaar' && <span className="badge badge-info sign-item-method">Aadhaar eSign</span>}
                    </div>
                    <button type="button" className="btn btn-primary" onClick={() => openSigning(item)} disabled={starting !== null}>
                      {starting === item.signer_id && <Spinner inline label="Opening" />}
                      Review and sign
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card">
            <div className="card-header">
              <h2>All my documents</h2>
            </div>
            {items.length === 0 ? (
              <EmptyState title="No documents yet">When someone sends you a document to sign, it appears here.</EmptyState>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Document</th>
                      <th>From</th>
                      <th>Sent</th>
                      <th>Status</th>
                      <th>
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item) => (
                      <tr key={item.signer_id} ref={item.signer_id === highlight && item.state !== 'ready' ? highlighted : undefined} className={item.signer_id === highlight ? 'row-highlight' : undefined}>
                        <td>
                          <strong>{item.document_name}</strong>
                          <div className="cell-sub">
                            <StateHint item={item} />
                          </div>
                        </td>
                        <td>{item.sender_name}</td>
                        <td>{formatDate(item.sent_at, { withTime: false })}</td>
                        <td>
                          <StateBadge state={item.state} />
                        </td>
                        <td className="row-actions">
                          {item.state === 'ready' && (
                            <button type="button" className="btn btn-primary btn-sm" onClick={() => openSigning(item)} disabled={starting !== null}>
                              Sign
                            </button>
                          )}
                          {item.can_download_signed && (
                            <a className="btn btn-success btn-sm" href={`/api/me/signing/${item.signer_id}/signed`}>
                              ↓ Signed copy
                            </a>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
      {user.employee && <IssuedDocuments />}
    </div>
  );
}

/** Letters, certificates and signed agreements HR has finished for this employee. */
function IssuedDocuments() {
  const from = useLoad('/hr/documents/mine');
  if (!from.data) return null;
  return (
    <Card title="From HR">
      <Table empty="No documents yet" rows={from.data} columns={[['title', 'Document', (d) => <><strong>{d.title}</strong><div className="cell-sub">{d.type}{(d.e_signed || d.manually_signed) && ', signed'}</div></>], ['finalised_at', 'Date', (d) => day(d.finalised_at)], ['act', '', (d) => <a className="btn btn-ghost btn-sm" href={`/api/hr/documents/mine/${d.id}/pdf`}>Download</a>]]} />
    </Card>
  );
}
