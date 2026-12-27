import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { api, fieldErrors, uploadWithProgress } from '../api/client.js';
import { useToast } from '../context/ToastContext.jsx';
import { formatDate } from '../lib/format.js';
import { Alert, EmptyState, Spinner } from './ui.jsx';

/** Shared building blocks for the HR pages: loading, tables, forms and actions. */

/** GET a path; reload() fetches again. Pass null to wait. */
export function useLoad(path) {
  const [state, setState] = useState({ data: null, error: null, body: null });
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++latest.current;
    if (!path) return setState({ data: null, error: null, body: null });
    try {
      const body = await api.get(path);
      if (mine === latest.current) setState({ data: body.data, body, error: null });
    } catch (error) {
      if (mine === latest.current) setState((s) => ({ ...s, error }));
    }
    return undefined;
  }, [path]);
  useEffect(() => {
    reload();
    return () => {
      latest.current++;
    };
  }, [reload]);
  return { ...state, reload };
}

/** Run a change, show the result as a toast, and refresh. Returns the response, or null if it failed. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (fn, message, after) => {
    setBusy(true);
    try {
      const res = await fn();
      if (message) toast.success(message);
      await after?.(res);
      return res ?? true;
    } catch (err) {
      toast.error([err.message, ...(err.details ?? []).map((d) => `${label(d.path)}: ${d.message}`)].join('. ').slice(0, 400));
      return null;
    } finally {
      setBusy(false);
    }
  }, [toast]);
  return [run, busy];
}

export const label = (key) => {
  const s = String(key ?? '').split('.').at(-1).replace(/_ids?$/, '').replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};
export const money = (n) => (n === null || n === undefined ? '—' : `${n < 0 ? '-' : ''}₹${Math.abs(Number(n)).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
export const day = (d) => (d ? formatDate(String(d).length === 10 ? `${d}T00:00:00` : d, { withTime: false }) : '—');
const pad = (n) => String(n).padStart(2, '0');
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export const thisMonth = () => today().slice(0, 7);
export const time = (v) => (v ? new Date(v).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '—');
export const fileUrl = (id) => `/api/hr/files/${id}?disposition=inline`;
export const options = (rows, text = 'name') => (rows ?? []).filter((r) => !r.is_archived).map((r) => [r.id, typeof text === 'function' ? text(r) : r[text]]);

const TONES = {
  success: ['present', 'approved', 'active', 'final', 'finalised', 'completed', 'applied', 'achieved', 'paid', 'accepted', 'available', 'resolved', 'on'],
  warning: ['half_day', 'pending', 'submitted', 'on_notice', 'signing', 'in_progress', 'pending_approval', 'pending_document', 'correction', 'due', 'requested', 'manager_review', 'self_assessment', 'maintenance', 'hold', 'unmarked', 'draft'],
  danger: ['absent', 'rejected', 'missing', 'failed', 'missed', 'suspended', 'declined'],
  info: ['wfh', 'leave', 'comp_off', 'pre_joining', 'scheduled', 'assigned', 'open'],
};
const WORDS = { wfh: 'Work from home', comp_off: 'Comp off', signing: 'Out for signature', final: 'Finished', void: 'Cancelled', correction: 'Returned', accepted: 'Accepted by mail server', unmarked: 'Not marked', pre_joining: 'Joining soon', manager_review: 'With manager', self_assessment: 'Self-assessment' };
export function Status({ value, text }) {
  if (!value) return <span className="muted">—</span>;
  const tone = Object.keys(TONES).find((t) => TONES[t].includes(value)) ?? 'neutral';
  return <span className={`badge badge-${tone}`}>{text ?? WORDS[value] ?? label(value)}</span>;
}

export function Page({ title, hint, actions, wide, children }) {
  return (
    <div className={`page ${wide ? 'page-wide' : ''}`}>
      <div className="page-header">
        <div>
          <h1>{title}</h1>
          {hint && <p className="muted">{hint}</p>}
        </div>
        {actions && <div className="header-actions">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

export function Card({ title, actions, children }) {
  return (
    <section className="card">
      {(title || actions) && <div className="card-header"><h2>{title}</h2><div className="header-actions">{actions}</div></div>}
      {children}
    </section>
  );
}

/** Shows a spinner or the error until data is there. */
export function Loaded({ from, children }) {
  if (from.error) return <Alert tone="danger" action={<button type="button" className="link-btn" onClick={from.reload}>Try again</button>}>{from.error.message}</Alert>;
  return from.data === null ? <Spinner /> : children(from.data);
}

/** columns: [key, label, render?] */
export function Table({ columns, rows, empty = 'Nothing here yet', rowKey = (r, i) => r.id ?? i }) {
  if (!rows.length) return <EmptyState title={empty} />;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr>{columns.map(([key, name]) => <th key={key}>{name || <span className="sr-only">Actions</span>}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => <tr key={rowKey(r, i)}>{columns.map(([key, name, render]) => <td key={key} className={name ? undefined : 'row-actions'}>{render ? render(r) : (r[key] ?? '—')}</td>)}</tr>)}
        </tbody>
      </table>
    </div>
  );
}

export function Stats({ items }) {
  return (
    <div className="stat-grid stat-grid-auto">
      {items.filter(Boolean).map(([name, value, tone]) => (
        <div key={name} className={`stat-card stat-static ${tone ? `stat-${tone}` : ''}`}><span className="stat-label">{name}</span><span className="stat-value">{value ?? '—'}</span></div>
      ))}
    </div>
  );
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.filter(Boolean).map(([key, name]) => <button key={key} type="button" role="tab" aria-selected={value === key} className={`tab ${value === key ? 'active' : ''}`} onClick={() => onChange(key)}>{name}</button>)}
    </div>
  );
}

export function Facts({ items }) {
  return <dl className="kv">{items.filter(Boolean).map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v === null || v === undefined || v === '' ? '—' : v}</dd></Fragment>)}</dl>;
}

export function Btn({ tone = 'ghost', small = true, ...props }) {
  return <button type="button" className={`btn btn-${tone} ${small ? 'btn-sm' : ''}`} {...props} />;
}

function FileInput({ purpose, value, onChange, name }) {
  const [state, setState] = useState(value ? 'Attached' : '');
  async function pick(e) {
    const file = e.target.files[0];
    if (!file) return;
    const form = new FormData();
    form.append('purpose', purpose);
    form.append('file', file);
    setState('Uploading…');
    try {
      const { data } = await uploadWithProgress('/hr/files', form, (n) => setState(`Uploading… ${n}%`));
      setState(data.file_name);
      onChange(data.id);
    } catch (err) {
      setState(err.message);
      onChange(null);
    }
  }
  return <><input type="file" id={name} onChange={pick} />{state && <span className="hint" role="status">{state}</span>}</>;
}

/**
 * One form field. f: { name, label, type, options, hint, wide, required, when(values), purpose, ... }
 * Types: text (default), email, number, date, month, time, textarea, select, checkbox, checks (several), file.
 */
export function Field({ f, value, onChange, error }) {
  const id = `f-${f.name}`;
  const common = { id, required: f.required, 'aria-invalid': error ? true : undefined, 'aria-describedby': error || f.hint ? `${id}-note` : undefined, disabled: f.disabled };
  const note = (error || f.hint) && <span id={`${id}-note`} className={error ? 'field-message' : 'hint'}>{error || f.hint}</span>;
  if (f.type === 'checkbox') return <div className={`field ${f.wide ? 'field-wide' : ''}`}><label className="checkbox-row"><input type="checkbox" {...common} checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} /> {f.label}</label>{note}</div>;
  let input;
  if (f.type === 'select') {
    input = <select {...common} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>{!f.noBlank && <option value="">{f.blank ?? 'Choose…'}</option>}{f.options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>;
  } else if (f.type === 'checks') {
    const chosen = (value ?? []).map(String);
    input = <div className="check-list" role="group" aria-label={f.label}>{f.options.length ? f.options.map(([v, t]) => <label key={v} className="checkbox-row"><input type="checkbox" checked={chosen.includes(String(v))} onChange={(e) => onChange(e.target.checked ? [...(value ?? []), v] : value.filter((x) => String(x) !== String(v)))} /> {t}</label>) : <span className="muted small">None available</span>}</div>;
  } else if (f.type === 'textarea') input = <textarea {...common} rows={f.rows ?? 4} className={f.mono ? 'mono' : undefined} maxLength={f.max} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
  else if (f.type === 'file') input = <FileInput purpose={f.purpose} name={id} value={value} onChange={onChange} />;
  else input = <input {...common} type={f.type ?? 'text'} step={f.type === 'number' ? (f.step ?? 'any') : undefined} min={f.min} max={f.maxValue} maxLength={f.max} list={f.suggest ? `${id}-list` : undefined} value={value ?? ''} onChange={(e) => onChange(e.target.value)} autoComplete="off" />;
  return (
    <div className={`field ${error ? 'field-error' : ''} ${f.wide || ['textarea', 'checks'].includes(f.type) ? 'field-wide' : ''}`}>
      <label className="field-label" htmlFor={f.type === 'checks' ? undefined : id}>{f.label}{f.required && <span aria-hidden="true"> *</span>}</label>
      {input}
      {f.suggest && <datalist id={`${id}-list`}>{f.suggest.map((s) => <option key={s} value={s} />)}</datalist>}
      {note}
    </div>
  );
}

/** A form from a field list. onSubmit gets the values; server field errors appear next to their fields. */
export function Form({ fields, initial = {}, onSubmit, submit = 'Save', onCancel, children }) {
  const [values, setValues] = useState(() => ({ ...Object.fromEntries(fields.filter((f) => f.type === 'select' && f.noBlank).map((f) => [f.name, f.options[0]?.[0]])), ...initial }));
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const shown = fields.filter((f) => !f.when || f.when(values));
  async function send(e) {
    e.preventDefault();
    e.stopPropagation(); // a dialog's form can sit inside another form's page
    setBusy(true);
    setErrors({});
    setMessage('');
    try {
      const sent = Object.fromEntries(shown.filter((f) => f.name).map((f) => [f.name, f.type === 'checkbox' ? Boolean(values[f.name]) : f.type === 'number' && (values[f.name] === '' || values[f.name] === undefined) ? undefined : values[f.name]]));
      await onSubmit(sent, values);
    } catch (err) {
      const found = fieldErrors(err);
      setErrors(found);
      const hidden = Object.entries(found).filter(([k]) => !shown.some((f) => f.name === k)).map(([k, v]) => `${label(k)}: ${v}`);
      setMessage([err.message, ...hidden].join('. '));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={send} className="stack">
      {message && <Alert tone="danger">{message}</Alert>}
      <div className="form-grid">{shown.map((f) => (f.heading ? <h3 key={f.heading} className="field-wide">{f.heading}</h3> : <Field key={f.name} f={f} value={values[f.name]} error={errors[f.name]} onChange={(v) => setValues((s) => ({ ...s, [f.name]: v, ...(f.changes?.(v, s) ?? {}) }))} />))}</div>
      {children}
      <div className="form-actions">
        {onCancel && <Btn small={false} onClick={onCancel} disabled={busy}>Cancel</Btn>}
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy && <Spinner inline label="Working" />}{submit}</button>
      </div>
    </form>
  );
}

/** A dialog, open while it is rendered. */
export function Dialog({ title, onClose, wide, children }) {
  const ref = useRef(null);
  useEffect(() => { if (!ref.current.open) ref.current.showModal(); }, []);
  return <dialog ref={ref} className={`dialog ${wide ? 'dialog-wide' : ''}`} onCancel={(e) => { e.preventDefault(); onClose(); }} aria-label={title}><div className="dialog-inner"><h2 className="dialog-title">{title}</h2>{children}</div></dialog>;
}

/** A form in a dialog: saves, says so, closes and refreshes. */
export function FormDialog({ title, message = 'Saved', onSubmit, onClose, onSaved, wide, intro, ...form }) {
  const toast = useToast();
  return (
    <Dialog title={title} onClose={onClose} wide={wide}>
      {intro && <p className="muted">{intro}</p>}
      <Form {...form} onCancel={onClose} onSubmit={async (values, all) => { const res = await onSubmit(values, all); if (message) toast.success(message); onClose(); await onSaved?.(res); }} />
    </Dialog>
  );
}

/** Keeps which dialog is open: open(name, item), and close. */
export function useDialog() {
  const [d, set] = useState(null);
  return { is: (name) => d?.name === name, item: d?.item, open: (name, item) => set({ name, item }), close: () => set(null) };
}

/** People for pickers (HR only). */
export function usePeople(enabled = true) {
  const { data } = useLoad(enabled ? '/hr/employees/options' : null);
  return (data ?? []).map((e) => [e.id, `${e.full_name} (${e.employee_code})`]);
}
export function useMasters() {
  return useLoad('/hr/masters').data;
}
