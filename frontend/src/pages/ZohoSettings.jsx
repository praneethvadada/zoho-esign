import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api/client.js';
import { Alert, ConfirmDialog, Spinner } from '../components/ui.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { formatDate, timeAgo } from '../lib/format.js';

const ERROR_TEXT = {
  invalid_state: 'The connection attempt expired or was tampered with. Please try again.',
  access_denied: 'Access was denied in Zoho. Approve the requested permissions to connect.',
  untrusted_accounts_server: 'Zoho redirected from an unexpected server, so the connection was refused.',
  no_refresh_token: 'Zoho did not issue a refresh token. Remove this app from your Zoho account’s connected apps, then connect again.',
  invalid_code: 'The authorisation code was rejected. Please try again.',
  invalid_client: 'Zoho rejected the client ID or secret. Check the server configuration.',
};

export function ZohoSettings() {
  const { refreshZoho } = useAuth();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [status, setStatus] = useState(null);
  const [verifying, setVerifying] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [busy, setBusy] = useState(false);

  async function load(verify = false) {
    const res = await api.get(`/zoho-sign/connection-status${verify ? '?verify=true' : ''}`);
    setStatus(res.data);
    return res.data;
  }

  useEffect(() => {
    load().catch((err) => toast.error(err.message));
    if (params.get('connected')) {
      toast.success('Zoho Sign connected');
      refreshZoho();
    }
    if (params.get('error')) toast.error(ERROR_TEXT[params.get('error')] || `Connection failed (${params.get('error')})`);
    if (params.get('connected') || params.get('error')) setParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function verify() {
    setVerifying(true);
    try {
      const s = await load(true);
      if (s.verified) toast.success('Connection works: Zoho Sign accepted an authenticated request.');
      else toast.error(`Connection test failed: ${s.verify_error}`);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setVerifying(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    try {
      await api.post('/zoho-sign/disconnect');
      toast.success('Disconnected from Zoho Sign');
      await load();
      refreshZoho();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
      setConfirmDisconnect(false);
    }
  }

  if (!status) return <Spinner />;

  return (
    <div className="page page-narrow">
      <div className="page-header">
        <div>
          <h1>Zoho Sign settings</h1>
          <p className="muted">Connect the Zoho Sign account that sends your documents.</p>
        </div>
      </div>

      {!status.configured && (
        <Alert tone="danger" title="Not configured">
          Set <code>ZOHO_SIGN_CLIENT_ID</code>, <code>ZOHO_SIGN_CLIENT_SECRET</code> and <code>ZOHO_SIGN_REDIRECT_URI</code> on the server, then restart it.
        </Alert>
      )}

      <section className="card">
        <div className="card-header">
          <h2>Connection</h2>
          <span className={`badge ${status.connected ? (status.connection_status === 'error' ? 'badge-danger' : 'badge-success') : 'badge-neutral'}`}>
            {status.connected ? (status.connection_status === 'error' ? 'Needs attention' : 'Connected') : 'Not connected'}
          </span>
        </div>
        <dl className="kv">
          <dt>Environment</dt>
          <dd>
            {status.environment === 'sandbox' ? (
              <>
                <span className="badge badge-test">Sandbox (test)</span> <span className="muted small">Watermarked, not legally binding, no credits used</span>
              </>
            ) : (
              <>
                <span className="badge badge-live">Production</span> <span className="muted small">Legally binding, uses credits</span>
              </>
            )}
          </dd>
          <dt>Data centre</dt>
          <dd className="mono">{status.data_center}</dd>
          <dt>API endpoint</dt>
          <dd className="mono small">{status.api_base_url}</dd>
          <dt>Credentials</dt>
          <dd>{status.source === 'database' ? 'Connected via OAuth (encrypted refresh token)' : status.source === 'environment' ? 'Refresh token from server environment' : '—'}</dd>
          <dt>Connected</dt>
          <dd>{formatDate(status.connected_at)}</dd>
          <dt>Last verified</dt>
          <dd>{status.last_verified_at ? timeAgo(status.last_verified_at) : '—'}</dd>
        </dl>
        {status.last_error && (
          <Alert tone="danger" title="Last error">
            {status.last_error}
          </Alert>
        )}
        <div className="form-actions">
          {status.connected && (
            <>
              <button type="button" className="btn btn-danger-ghost" onClick={() => setConfirmDisconnect(true)}>
                Disconnect
              </button>
              <button type="button" className="btn btn-secondary" onClick={verify} disabled={verifying}>
                {verifying && <Spinner inline label="Testing" />}
                Test connection
              </button>
            </>
          )}
          <a className={`btn btn-primary ${status.configured ? '' : 'disabled'}`} href={status.configured ? '/api/zoho-sign/connect' : undefined} aria-disabled={!status.configured}>
            {status.source === 'database' ? 'Reconnect' : 'Connect Zoho Sign'}
          </a>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <h2>Webhooks</h2>
          <span className={`badge ${status.webhook?.secret_configured ? 'badge-success' : 'badge-warning'}`}>
            {status.webhook?.secret_configured ? 'HMAC secret set' : 'No secret'}
          </span>
        </div>
        <p className="muted small">Webhooks give instant status updates. Without them, status is still synchronised every {Math.round((status.sync?.interval_seconds ?? 300) / 60)} minute(s).</p>
        <ol className="steps-list">
          <li>
            In Zoho Sign, open <strong>Settings › Developer Settings › Webhooks</strong> and create a webhook.
          </li>
          <li>
            Callback URL:{' '}
            <code className="copyable" onClick={() => navigator.clipboard?.writeText(status.webhook?.endpoint).then(() => toast.info('Copied'))} title="Click to copy">
              {status.webhook?.endpoint}
            </code>
          </li>
          <li>Select the document events (sent, completed, expired, recalled) and recipient events (viewed, signed, approved, declined).</li>
          <li>
            Under Security settings enable the <strong>HMAC signature</strong> and put the same secret in the server’s <code>ZOHO_SIGN_WEBHOOK_SECRET</code>.
          </li>
        </ol>
        <dl className="kv">
          <dt>Last event received</dt>
          <dd>{status.webhook?.last_received_at ? `${timeAgo(status.webhook.last_received_at)} (${formatDate(status.webhook.last_received_at)})` : 'Never'}</dd>
          <dt>Fallback sync</dt>
          <dd>{status.sync?.enabled ? `Every ${status.sync.interval_seconds} seconds` : 'Disabled'}</dd>
        </dl>
      </section>

      <ConfirmDialog open={confirmDisconnect} title="Disconnect Zoho Sign?" confirmLabel="Disconnect" tone="danger" busy={busy} onCancel={() => setConfirmDisconnect(false)} onConfirm={disconnect}>
        <p>The refresh token will be revoked. Documents already sent stay at Zoho, but statuses will not update and nothing new can be sent until you reconnect.</p>
      </ConfirmDialog>
    </div>
  );
}
