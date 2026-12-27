import { useEffect, useState } from 'react';
import { api, fieldErrors } from '../api/client.js';
import { Alert, ConfirmDialog, Spinner } from '../components/ui.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { formatDate } from '../lib/format.js';

/** People: who can log in to this platform, and what they may do. Administrators only. */
const ROLES = [
  { value: 'hr', label: 'HR', hint: 'Everything in HR: employees, documents, payroll and features' },
  { value: 'admin', label: 'Administrator', hint: 'Everything, including accounts, Zoho Sign, email and the audit log' },
  { value: 'employee', label: 'Employee', hint: 'Only signs documents. Add staff under Employees instead, so they get a full record.' },
];
/** Roles from before TRIVON PEOPLE keep working for the accounts that have them, but are no longer given out. */
const ROLE_LABEL = { ...Object.fromEntries(ROLES.map((r) => [r.value, r.label])), sender: 'Sender (earlier role)', viewer: 'Viewer (earlier role)' };

/** A random 14-character password without look-alike characters. */
function generatePassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(14));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

const blank = () => ({ name: '', email: '', role: 'hr', password: generatePassword() });

export function People() {
  const { user } = useAuth();
  const toast = useToast();
  const [people, setPeople] = useState(null);
  const [error, setError] = useState(null);
  const [form, setForm] = useState(blank);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [credentials, setCredentials] = useState(null); // shown once after create / reset
  const [resetting, setResetting] = useState(null); // person
  const [busyId, setBusyId] = useState(null);

  async function load() {
    try {
      setPeople((await api.get('/users')).data);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }
  useEffect(() => {
    load();
  }, []);

  async function add(e) {
    e.preventDefault();
    setSaving(true);
    setErrors({});
    try {
      const res = await api.post('/users', form);
      setCredentials({ name: res.data.name, email: res.data.email, password: form.password, isNew: true });
      setForm(blank());
      await load();
    } catch (err) {
      setErrors(fieldErrors(err));
      if (!Object.keys(fieldErrors(err)).length) toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function change(person, patch, message) {
    setBusyId(person.id);
    try {
      await api.patch(`/users/${person.id}`, patch);
      if (message) toast.success(message);
      await load();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusyId(null);
    }
  }

  async function resetPassword() {
    const person = resetting;
    const password = generatePassword();
    setBusyId(person.id);
    try {
      await api.patch(`/users/${person.id}`, { password });
      setCredentials({ name: person.name, email: person.email, password, isNew: false });
      setResetting(null);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusyId(null);
    }
  }

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const fieldClass = (key) => `field ${errors[key] ? 'field-error' : ''}`;

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>User accounts</h1>
          <p className="muted">Everyone who can sign in. Create HR and administrator accounts here; add staff under Employees.</p>
        </div>
      </div>

      {credentials && (
        <Alert
          tone="success"
          title={credentials.isNew ? `${credentials.name} can now log in` : `New password for ${credentials.name}`}
          action={
            <button type="button" className="link-btn" onClick={() => setCredentials(null)}>
              Done
            </button>
          }
        >
          Share these with them privately. The password is not shown again.
          <dl className="credentials">
            <dt>Email</dt>
            <dd className="mono">{credentials.email}</dd>
            <dt>Password</dt>
            <dd className="mono">{credentials.password}</dd>
          </dl>
        </Alert>
      )}

      <section className="card">
        <div className="card-header">
          <h2>Add an account</h2>
        </div>
        <form className="form-grid" onSubmit={add} noValidate>
          <label className={fieldClass('name')}>
            <span className="field-label">Full name</span>
            <input value={form.name} maxLength={150} onChange={set('name')} required autoComplete="off" />
            {errors.name && <span className="field-message">{errors.name}</span>}
          </label>
          <label className={fieldClass('email')}>
            <span className="field-label">Email</span>
            <input type="email" value={form.email} onChange={set('email')} required autoComplete="off" />
            {errors.email && <span className="field-message">{errors.email}</span>}
          </label>
          <label className={fieldClass('role')}>
            <span className="field-label">Role</span>
            <select value={form.role} onChange={set('role')}>
              {ROLES.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
            <span className="hint">{ROLES.find((r) => r.value === form.role)?.hint}</span>
          </label>
          <label className={fieldClass('password')}>
            <span className="field-label">First password</span>
            <span className="password-row">
              <input className="mono" value={form.password} minLength={10} onChange={set('password')} required autoComplete="new-password" />
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setForm((f) => ({ ...f, password: generatePassword() }))}>
                New
              </button>
            </span>
            {errors.password ? <span className="field-message">{errors.password}</span> : <span className="hint">At least 10 characters.</span>}
          </label>
          <div className="form-actions field-wide">
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving && <Spinner inline label="Saving" />}
              Add person
            </button>
          </div>
        </form>
      </section>

      <section className="card">
        <div className="card-header">
          <h2>Everyone</h2>
          {people && <span className="muted small">{people.filter((p) => p.is_active).length} active</span>}
        </div>
        {error && <Alert tone="danger">{error.message}</Alert>}
        {!people ? (
          <Spinner />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Role</th>
                  <th>Last login</th>
                  <th>Status</th>
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {people.map((p) => {
                  const self = p.id === user.id;
                  return (
                    <tr key={p.id} className={p.is_active ? undefined : 'row-muted'}>
                      <td>
                        <strong>{p.name}</strong>
                        {self && <span className="muted small"> (you)</span>}
                        <div className="cell-sub">{p.email}</div>
                      </td>
                      <td>
                        {self ? (
                          ROLE_LABEL[p.role] ?? p.role
                        ) : (
                          <select
                            aria-label={`Role of ${p.name}`}
                            value={p.role}
                            disabled={busyId === p.id}
                            onChange={(e) => change(p, { role: e.target.value }, `${p.name} is now ${ROLE_LABEL[e.target.value]}`)}
                          >
                            {!ROLES.some((r) => r.value === p.role) && <option value={p.role}>{ROLE_LABEL[p.role] ?? p.role}</option>}
                            {ROLES.map((r) => (
                              <option key={r.value} value={r.value}>
                                {r.label}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td>{p.last_login_at ? formatDate(p.last_login_at) : <span className="muted">Never</span>}</td>
                      <td>{p.is_active ? <span className="badge badge-success">Active</span> : <span className="badge badge-muted">Switched off</span>}</td>
                      <td className="row-actions">
                        {!self && (
                          <>
                            <button type="button" className="btn btn-ghost btn-sm" disabled={busyId === p.id} onClick={() => setResetting(p)}>
                              Reset password
                            </button>
                            <button
                              type="button"
                              className={`btn btn-sm ${p.is_active ? 'btn-danger-ghost' : 'btn-ghost'}`}
                              disabled={busyId === p.id}
                              onClick={() => change(p, { is_active: !p.is_active }, p.is_active ? `${p.name} can no longer log in` : `${p.name} can log in again`)}
                            >
                              {p.is_active ? 'Switch off' : 'Switch on'}
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ConfirmDialog
        open={Boolean(resetting)}
        title={`Reset the password for ${resetting?.name ?? ''}?`}
        confirmLabel="Reset password"
        busy={busyId === resetting?.id}
        onConfirm={resetPassword}
        onCancel={() => setResetting(null)}
      >
        A new password is created and shown once, for you to share with them. Their current password stops working.
      </ConfirmDialog>
    </div>
  );
}
