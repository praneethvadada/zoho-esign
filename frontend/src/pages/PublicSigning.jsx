import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client.js';
import { Spinner } from '../components/ui.jsx';
import { formatDate } from '../lib/format.js';
import { rememberSigningReturn, useSigningFinished } from '../lib/signing.js';

/**
 * Where signers sign, on this website. They arrive from the email link
 * /sign#<token>. The token stays in the URL fragment, which browsers never
 * send to the server; it is posted to the API in the request body.
 * Nothing here names the signing provider.
 */
export function PublicSigning() {
  const token = useMemo(() => window.location.hash.replace(/^#/, ''), []);
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);
  const [signUrl, setSignUrl] = useState(null);
  const [starting, setStarting] = useState(false);
  const [result, setResult] = useState(() => new URLSearchParams(window.location.search).get('result'));

  const load = useCallback(
    async (refresh = false) => {
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
        setError('This signing link is incomplete. Open it again from your email, or copy the whole link into your browser.');
        return;
      }
      try {
        const res = await api.post('/public/signing/lookup', { token, refresh });
        setInfo(res.data);
        setError(null);
        document.title = `${res.data.document_name} · ${res.data.app_name}`;
      } catch (err) {
        setError(err.status === 404 ? 'This signing link is not valid or is no longer available.' : err.message);
      }
    },
    [token],
  );

  useEffect(() => {
    load(Boolean(result));
    if (result) window.history.replaceState(null, '', `/sign${window.location.hash}`);
    // Only on first render: `result` comes from the URL when returning from a full-window signing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The completion page loaded inside the frame tells us signing has finished.
  useSigningFinished((finished) => {
    setSignUrl(null);
    setResult(finished);
    load(true);
  });

  async function openSigning({ fullWindow = false } = {}) {
    setStarting(true);
    try {
      const res = await api.post('/public/signing/session', { token });
      // If signing ends outside this page, the completion page uses this to bring the signer back here.
      rememberSigningReturn({ token });
      if (fullWindow) {
        window.location.assign(res.data.sign_url);
        return;
      }
      setSignUrl(res.data.sign_url);
    } catch (err) {
      if (err.status === 409) await load(true);
      else setError(err.message);
    } finally {
      setStarting(false);
    }
  }

  const appName = info?.app_name || 'Document Signing';

  return (
    <div className="public-shell">
      <header className="public-header">
        <span className="public-brand">{appName}</span>
        <span className="public-secure" aria-label="Secure connection">
          🔒 Secure signing
        </span>
      </header>

      {signUrl ? (
        <main className="public-signing">
          <div className="public-signing-bar">
            <strong>{info?.document_name}</strong>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => openSigning({ fullWindow: true })} disabled={starting}>
              Page not loading? Open it in this window
            </button>
          </div>
          <iframe title={`Sign ${info?.document_name ?? 'the document'}`} src={signUrl} className="signing-frame" referrerPolicy="no-referrer" />
        </main>
      ) : (
        <main className="public-main">
          <section className="card public-card">
            {error ? (
              <Message title="We couldn't open this link">{error}</Message>
            ) : !info ? (
              <Spinner label="Loading your document…" />
            ) : (
              <SignerView info={info} result={result} starting={starting} onStart={() => openSigning()} />
            )}
          </section>
          <p className="public-foot muted small">{appName} · Secure electronic signing</p>
        </main>
      )}
    </div>
  );
}

function Message({ title, tone, children }) {
  return (
    <div className={`public-message ${tone ? `public-message-${tone}` : ''}`}>
      <h1>{title}</h1>
      <div className="muted">{children}</div>
    </div>
  );
}

function SignerView({ info, result, starting, onStart }) {
  const doc = <strong>“{info.document_name}”</strong>;
  const sender = info.sender_name || 'The sender';

  if (result === 'later' && info.state === 'ready') {
    return <Message title="No problem">Come back to the link in your email whenever you are ready to sign {doc}.</Message>;
  }
  if (result === 'declined' || info.state === 'declined') {
    return <Message title="Signing declined">You declined to sign {doc}. {sender} has been told.</Message>;
  }

  switch (info.state) {
    case 'ready':
      return (
        <div className="public-ready">
          <p className="public-greeting">Hello {info.recipient_name},</p>
          <h1>
            {sender} has asked you to sign {doc}
          </h1>
          {info.signing_method === 'aadhaar' && (
            <div className="public-note">
              <strong>You will sign with Aadhaar eSign.</strong> When you sign, you will be asked for your Aadhaar number (or Virtual ID) and the OTP
              sent to the mobile number linked to your Aadhaar.
            </div>
          )}
          {info.expires_at && <p className="muted small">Please sign before {formatDate(info.expires_at, { withTime: false })}.</p>}
          <button type="button" className="btn btn-primary btn-lg" onClick={onStart} disabled={starting}>
            {starting && <Spinner inline label="Opening" />}
            Review and sign
          </button>
        </div>
      );
    case 'waiting':
      return <Message title="It isn't your turn yet">Someone else needs to sign {doc} before you. We will email you as soon as it is your turn.</Message>;
    case 'signed':
      return (
        <Message title="Thank you, you've signed" tone="success">
          Your signature on {doc} has been recorded. {sender} will be notified, and the document is complete once everyone has signed.
        </Message>
      );
    case 'completed':
      return (
        <Message title="All done" tone="success">
          {doc} has been signed by everyone. Thank you.
        </Message>
      );
    case 'expired':
      return <Message title="This request has expired">{doc} can no longer be signed. Contact {sender} if you still need to sign it.</Message>;
    case 'recalled':
      return <Message title="This request was withdrawn">{sender} has withdrawn the request to sign {doc}.</Message>;
    default:
      return <Message title="Not available">{doc} is not available for signing right now. Please try again later.</Message>;
  }
}
