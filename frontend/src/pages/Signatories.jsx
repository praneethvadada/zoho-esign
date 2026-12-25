import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { api, fieldErrors } from '../api/client.js';
import { Alert, Spinner, WizardSteps } from '../components/ui.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { signerColor } from '../lib/fields.js';
import { useDocument } from '../lib/useDocument.js';

let tempId = 0;
const blankSigner = (order) => ({
  key: `new-${++tempId}`,
  recipient_name: '',
  recipient_email: '',
  recipient_country_code: '',
  recipient_phone: '',
  designation: '',
  signing_order: order,
  action_type: 'SIGN',
  // null = use the server's defaults (see methodOf / verificationOf below).
  verification_type: null,
  signing_method: null,
  verification_code: '',
  has_verification_code: false,
  private_notes: '',
});

export function Signatories() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { zoho, can } = useAuth();
  const aadhaarRequired = Boolean(zoho?.aadhaar?.required);
  const aadhaarAvailable = Boolean(zoho?.aadhaar?.available);
  const aadhaarDefault = Boolean(zoho?.aadhaar?.default);
  const embedded = Boolean(zoho?.embedded_signing);
  // When Aadhaar is mandatory the server stores AADHAAR for every signer whatever is sent.
  const methodOf = (s) => (aadhaarRequired ? 'AADHAAR' : s.signing_method ?? (aadhaarDefault && aadhaarAvailable ? 'AADHAAR' : 'STANDARD'));
  // Signing on this website: the personal link already identifies the signer, and Zoho's
  // email/SMS codes would arrive with Zoho's branding, so new signers default to none.
  const verificationOf = (s) => s.verification_type ?? (embedded ? 'NONE' : 'EMAIL');
  const { document, error, loading } = useDocument(id);
  const [signers, setSigners] = useState([]);
  const [isSequential, setIsSequential] = useState(true);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [saving, setSaving] = useState(false);
  // People with an account here: pick them by name or email; they sign from "My documents".
  const [people, setPeople] = useState([]);
  const canPickPeople = can('documents:create');
  useEffect(() => {
    if (!canPickPeople) return;
    api
      .get('/users/directory')
      .then((r) => setPeople(r.data))
      .catch(() => {});
  }, [canPickPeople]);
  const personByEmail = (email) => people.find((p) => p.email === String(email).trim().toLowerCase());

  useEffect(() => {
    if (!document) return;
    setIsSequential(document.is_sequential);
    setSigners(
      document.signers.length
        ? document.signers.map((s) => ({
            ...blankSigner(s.signing_order),
            ...s,
            key: `s-${s.id}`,
            recipient_phone: s.recipient_phone ?? '',
            recipient_country_code: s.recipient_country_code ?? '',
            designation: s.designation ?? '',
            private_notes: s.private_notes ?? '',
            verification_code: '',
          }))
        : [blankSigner(1)],
    );
  }, [document]);

  if (loading) return <Spinner />;
  if (error) return <Alert tone="danger" title="Could not load the document">{error.message}</Alert>;
  if (!document.capabilities.can_edit) return <Navigate to={`/documents/${id}`} replace />;

  function update(key, patch) {
    setSigners((prev) => prev.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  }

  /** Typing or picking a colleague's name or email fills in the other one. */
  function pickName(s, name) {
    const match = people.find((p) => p.name === name);
    update(s.key, match && !s.recipient_email ? { recipient_name: name, recipient_email: match.email } : { recipient_name: name });
  }
  function pickEmail(s, email) {
    const match = personByEmail(email);
    update(s.key, match && !s.recipient_name ? { recipient_email: email, recipient_name: match.name } : { recipient_email: email });
  }

  function move(index, delta) {
    setSigners((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(index + delta, 0, item);
      return next.map((s, i) => ({ ...s, signing_order: i + 1 }));
    });
  }

  function remove(key) {
    setSigners((prev) => prev.filter((s) => s.key !== key).map((s, i) => ({ ...s, signing_order: i + 1 })));
  }

  async function onSubmit(e) {
    e.preventDefault();
    setSaving(true);
    setErrors({});
    setFormError(null);
    const payload = {
      is_sequential: isSequential,
      signers: signers.map((s, i) => ({
        ...(s.id ? { id: s.id } : {}),
        recipient_name: s.recipient_name,
        recipient_email: s.recipient_email,
        recipient_phone: s.recipient_phone,
        recipient_country_code: s.recipient_country_code,
        designation: s.designation,
        signing_order: i + 1,
        action_type: s.action_type,
        verification_type: verificationOf(s),
        signing_method: s.action_type === 'SIGN' ? methodOf(s) : 'STANDARD',
        verification_code: s.verification_code,
        private_notes: s.private_notes,
      })),
    };
    try {
      await api.put(`/documents/${id}/signers`, payload);
      toast.success('Recipients saved');
      navigate(`/documents/${id}/fields`);
    } catch (err) {
      setErrors(fieldErrors(err));
      setFormError(err.message);
    } finally {
      setSaving(false);
    }
  }

  const err = (i, field) => errors[`signers.${i}.${field}`];

  return (
    <div className="page page-narrow">
      <WizardSteps current={1} />
      <div className="page-header">
        <div>
          <h1>Recipients</h1>
          <p className="muted">
            Who needs to act on <strong>{document.document_name}</strong>?
          </p>
        </div>
      </div>

      <form onSubmit={onSubmit} className="stack" noValidate>
        {people.length > 0 && (
          <>
            <datalist id="people-names">
              {people.map((p) => (
                <option key={p.email} value={p.name}>
                  {p.email}
                </option>
              ))}
            </datalist>
            <datalist id="people-emails">
              {people.map((p) => (
                <option key={p.email} value={p.email}>
                  {p.name}
                </option>
              ))}
            </datalist>
          </>
        )}
        <div className="card">
          <span className="field-label" id="mode-label">
            Signing order
          </span>
          <div className="segmented" role="radiogroup" aria-labelledby="mode-label">
            <button type="button" role="radio" aria-checked={isSequential} className={isSequential ? 'active' : ''} onClick={() => setIsSequential(true)}>
              <strong>Sequential</strong>
              <span>Recipients act one after another, in the order below</span>
            </button>
            <button type="button" role="radio" aria-checked={!isSequential} className={!isSequential ? 'active' : ''} onClick={() => setIsSequential(false)}>
              <strong>Parallel</strong>
              <span>Everyone receives the document at the same time</span>
            </button>
          </div>
        </div>

        {formError && <Alert tone="danger" title="Please fix the highlighted fields">{errors.signers || formError}</Alert>}

        {signers.map((s, i) => (
          <fieldset key={s.key} className="card signer-card" style={{ '--signer-color': signerColor(i) }}>
            <legend className="signer-legend">
              {isSequential && <span className="order-badge">{i + 1}</span>}
              {s.recipient_name || `Recipient ${i + 1}`}
            </legend>
            <div className="signer-tools">
              {isSequential && (
                <>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">
                    ↑
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={i === signers.length - 1} onClick={() => move(i, 1)} aria-label="Move down">
                    ↓
                  </button>
                </>
              )}
              <button type="button" className="btn btn-ghost btn-sm" disabled={signers.length === 1} onClick={() => remove(s.key)}>
                Remove
              </button>
            </div>
            <div className="form-grid">
              <label className={`field ${err(i, 'recipient_name') ? 'field-error' : ''}`}>
                <span className="field-label">Full name *</span>
                <input value={s.recipient_name} maxLength={150} list={people.length ? 'people-names' : undefined} autoComplete="off" onChange={(e) => pickName(s, e.target.value)} aria-invalid={Boolean(err(i, 'recipient_name'))} />
                {err(i, 'recipient_name') && <span className="field-message">{err(i, 'recipient_name')}</span>}
              </label>
              <label className={`field ${err(i, 'recipient_email') ? 'field-error' : ''}`}>
                <span className="field-label">Email address *</span>
                <input type="email" value={s.recipient_email} list={people.length ? 'people-emails' : undefined} autoComplete="off" onChange={(e) => pickEmail(s, e.target.value)} aria-invalid={Boolean(err(i, 'recipient_email'))} />
                {err(i, 'recipient_email') ? (
                  <span className="field-message">{err(i, 'recipient_email')}</span>
                ) : (
                  personByEmail(s.recipient_email) && <span className="hint">Has an account here: signs from My documents after logging in.</span>
                )}
              </label>
              <label className="field">
                <span className="field-label">Designation</span>
                <input value={s.designation} maxLength={150} placeholder="e.g. Director" onChange={(e) => update(s.key, { designation: e.target.value })} />
              </label>
              <div className={`field ${err(i, 'recipient_phone') ? 'field-error' : ''}`}>
                <span className="field-label">Mobile number {verificationOf(s) === 'SMS' ? '*' : '(optional)'}</span>
                <div className="phone-row">
                  <input aria-label="Country code" className="cc-input" placeholder="+91" value={s.recipient_country_code} onChange={(e) => update(s.key, { recipient_country_code: e.target.value })} />
                  <input aria-label="Mobile number" inputMode="numeric" placeholder="9876543210" value={s.recipient_phone} onChange={(e) => update(s.key, { recipient_phone: e.target.value.replace(/\D/g, '') })} />
                </div>
                {(err(i, 'recipient_phone') || err(i, 'recipient_country_code')) && <span className="field-message">{err(i, 'recipient_phone') || err(i, 'recipient_country_code')}</span>}
              </div>
              <label className="field">
                <span className="field-label">Action</span>
                <select value={s.action_type} onChange={(e) => update(s.key, { action_type: e.target.value })}>
                  <option value="SIGN">Needs to sign</option>
                  <option value="APPROVER">Needs to approve</option>
                  <option value="VIEW">Receives a copy (view only)</option>
                </select>
              </label>
              <label className="field">
                <span className="field-label">Identity verification</span>
                <select value={verificationOf(s)} onChange={(e) => update(s.key, { verification_type: e.target.value })}>
                  <option value="EMAIL">Email one-time code</option>
                  <option value="SMS">SMS one-time code</option>
                  <option value="OFFLINE">Offline code (you share it)</option>
                  <option value="NONE">No extra verification</option>
                </select>
                {embedded && s.action_type === 'SIGN' && ['EMAIL', 'SMS'].includes(verificationOf(s)) && (
                  <span className="hint">Email and SMS codes are sent by Zoho with Zoho&apos;s branding. Choose another option to keep Zoho out of sight.</span>
                )}
              </label>
              {s.action_type === 'SIGN' && (
                <label className={`field ${err(i, 'signing_method') ? 'field-error' : ''}`}>
                  <span className="field-label">Signing method</span>
                  <select
                    value={methodOf(s)}
                    disabled={aadhaarRequired}
                    onChange={(e) => update(s.key, { signing_method: e.target.value })}
                  >
                    <option value="STANDARD" disabled={aadhaarRequired}>
                      Electronic signature
                    </option>
                    <option value="AADHAAR" disabled={!aadhaarAvailable && methodOf(s) !== 'AADHAAR'}>
                      Aadhaar eSign (OTP to Aadhaar-linked mobile)
                    </option>
                  </select>
                  <span className="hint">
                    {aadhaarRequired
                      ? 'Aadhaar eSign is required for every signer.'
                      : !aadhaarAvailable
                        ? 'Aadhaar eSign needs a Zoho Sign account in the India data centre.'
                        : aadhaarDefault
                          ? 'Aadhaar eSign is selected by default; change it if this signer should sign normally. 2 Zoho Sign credits per Aadhaar signature.'
                          : 'Aadhaar eSign uses 2 Zoho Sign credits per signature.'}
                  </span>
                  {err(i, 'signing_method') && <span className="field-message">{err(i, 'signing_method')}</span>}
                </label>
              )}
              {verificationOf(s) === 'OFFLINE' && (
                <label className={`field ${err(i, 'verification_code') ? 'field-error' : ''}`}>
                  <span className="field-label">Verification code {s.has_verification_code ? '(leave blank to keep current)' : '*'}</span>
                  <input type="password" autoComplete="new-password" minLength={4} maxLength={32} value={s.verification_code} onChange={(e) => update(s.key, { verification_code: e.target.value })} />
                  <span className="hint">Share this code with the recipient yourself, e.g. by phone.</span>
                  {err(i, 'verification_code') && <span className="field-message">{err(i, 'verification_code')}</span>}
                </label>
              )}
              <label className="field field-wide">
                <span className="field-label">Private note to this recipient</span>
                <textarea rows={2} maxLength={1000} value={s.private_notes} onChange={(e) => update(s.key, { private_notes: e.target.value })} />
              </label>
            </div>
          </fieldset>
        ))}

        <button type="button" className="btn btn-secondary" onClick={() => setSigners((p) => [...p, blankSigner(p.length + 1)])} disabled={signers.length >= 25}>
          + Add recipient
        </button>

        <div className="form-actions">
          <button type="button" className="btn btn-ghost" onClick={() => navigate(`/documents/${id}`)}>
            Back to document
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving && <Spinner inline label="Saving" />}
            Save and place fields
          </button>
        </div>
      </form>
    </div>
  );
}
