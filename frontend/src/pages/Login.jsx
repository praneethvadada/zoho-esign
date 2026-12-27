import { useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { api } from '../api/client.js';
import { Alert, Spinner } from '../components/ui.jsx';
import { useAuth } from '../context/AuthContext.jsx';

/** Sign in with a code sent by email, or with a password. */
export function Login() {
  const { user, login, loginWithCode } = useAuth();
  const location = useLocation();
  const [app, setApp] = useState(null);
  const [mode, setMode] = useState('code'); // 'code' | 'password'
  const [sent, setSent] = useState(false);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    api.get('/auth/app').then((r) => {
      setApp(r.data);
      document.title = r.data.app_name;
      if (!r.data.code_login) setMode('password');
    }).catch(() => {});
  }, []);
  useEffect(() => {
    if (!wait) return undefined;
    const t = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  if (user) return <Navigate to={location.state?.from || '/'} replace />;

  async function run(fn) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  const requestCode = () => run(async () => {
    await api.post('/auth/otp/request', { email });
    setSent(true);
    setCode('');
    setWait(60);
  });
  function onSubmit(e) {
    e.preventDefault();
    if (mode === 'password') run(() => login(email, password));
    else if (!sent) requestCode();
    else run(() => loginWithCode(email, code));
  }
  const choose = (next) => {
    setMode(next);
    setSent(false);
    setError('');
  };
  const ready = email && (mode === 'password' ? password : !sent || code.length === 6);

  return (
    <div className="login-page">
      <form className="login-card" onSubmit={onSubmit} noValidate>
        <div className="login-brand">
          <svg viewBox="0 0 32 32" width="40" height="40" aria-hidden="true">
            <rect width="32" height="32" rx="8" fill="var(--accent)" />
            <path d="M9 21c3-1 4-9 7-9s1 7 4 7 2-3 3-3" stroke="white" strokeWidth="2.2" fill="none" strokeLinecap="round" />
          </svg>
          <h1>{app?.app_name || 'TRIVON PEOPLE'}</h1>
          <p className="muted">Sign in with your registered email address.</p>
        </div>
        {error && <Alert tone="danger">{error}</Alert>}
        <label className="field">
          <span className="field-label">Email</span>
          <input type="email" autoComplete="username" value={email} readOnly={sent} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </label>
        {mode === 'password' && (
          <label className="field">
            <span className="field-label">Password</span>
            <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </label>
        )}
        {mode === 'code' && sent && (
          <label className="field">
            <span className="field-label">6-digit code</span>
            <input className="code-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus />
            <span className="hint">If {email} has an account, a code is on its way. It works for 10 minutes.</span>
          </label>
        )}
        <button type="submit" className="btn btn-primary btn-block" disabled={busy || !ready}>
          {busy && <Spinner inline label="Working" />}
          {mode === 'code' && !sent ? 'Email me a code' : 'Sign in'}
        </button>
        {mode === 'code' && sent && (
          <div className="form-actions">
            <button type="button" className="link-btn" onClick={() => setSent(false)}>Change email</button>
            <button type="button" className="link-btn" disabled={busy || wait > 0} onClick={requestCode}>{wait ? `Send again in ${wait}s` : 'Send again'}</button>
          </div>
        )}
        {app?.code_login && <button type="button" className="link-btn" onClick={() => choose(mode === 'code' ? 'password' : 'code')}>{mode === 'code' ? 'Use a password instead' : 'Use an emailed code instead'}</button>}
      </form>
    </div>
  );
}
