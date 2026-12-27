import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../../api/client.js';
import { Btn, Card, Facts, FormDialog, Loaded, Page, Status, Table, day, label, useAction, useDialog, useLoad, usePeople } from '../../components/kit.jsx';
import { Alert, Pagination, StatusBadge } from '../../components/ui.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { formatDate } from '../../lib/format.js';

/** How a document is signed; used when creating one and as a type's default. */
export const signingFields = [
  { name: 'mode', label: 'Signature', type: 'select', noBlank: true, options: [['none', 'Not needed'], ['employee', 'Employee signs'], ['company', 'Company signs'], ['both', 'Company, then employee'], ['both_reversed', 'Employee, then company'], ['parallel', 'Both, in any order']] },
  { name: 'verification', label: 'Identity check', type: 'select', noBlank: true, when: (v) => v.mode !== 'none', options: [['', 'Standard'], ['EMAIL', 'Email code'], ['SMS', 'SMS code'], ['NONE', 'None']] },
  { name: 'method', label: 'Employee signs with', type: 'select', noBlank: true, when: (v) => !['none', 'company'].includes(v.mode), options: [['STANDARD', 'Electronic signature'], ['AADHAAR', 'Aadhaar eSign']] },
  { name: 'expiry_days', label: 'Expires after (days)', type: 'number', min: 1, when: (v) => v.mode !== 'none' }, { name: 'reminder_days', label: 'Remind every (days)', type: 'number', min: 1, when: (v) => v.mode !== 'none' },
];
const PARTIES = { none: [], employee: ['employee'], company: ['company'], both: ['company', 'employee'], both_reversed: ['employee', 'company'], parallel: ['company', 'employee'] };
export const signingBody = (v, extra = []) => ({ required: v.mode !== 'none', parties: PARTIES[v.mode], order: v.mode === 'parallel' ? 'parallel' : 'sequential', verification: v.verification ?? '', method: v.method ?? 'STANDARD', expiry_days: v.expiry_days || null, reminder_days: v.reminder_days || null, extra });
export const signingInitial = (s) => ({ mode: !s?.required ? 'none' : s.parties.length === 1 ? s.parties[0] : s.order === 'parallel' ? 'parallel' : s.parties[0] === 'employee' ? 'both_reversed' : 'both', verification: s?.verification ?? '', method: s?.method ?? 'STANDARD', expiry_days: s?.expiry_days ?? '', reminder_days: s?.reminder_days ?? '' });

export function DocumentList({ employeeId, stage, status, search }) {
  const [page, setPage] = useState(1);
  const q = new URLSearchParams(Object.entries({ employee_id: employeeId, stage, status, search, page, pageSize: 25 }).filter(([, v]) => v));
  const from = useLoad(`/hr/documents?${q}`);
  return (
    <Loaded from={from}>
      {(rows) => <>
        <Table empty="No documents" rows={rows} columns={[['title', 'Document', (d) => <><Link className="doc-link" to={`/hr/documents/${d.id}`}>{d.title}</Link>{d.version > 1 && <span className="cell-sub"> version {d.version}</span>}</>], ['type_name', 'Type'], ['status', 'Status', (d) => <><Status value={d.status} />{d.document_status && <> <StatusBadge status={d.document_status} /></>}{d.manual_file_id && <span className="cell-sub"> signed on paper</span>}</>], ['created_at', 'Created', (d) => day(d.created_at)], ['finalised_at', 'Finished', (d) => day(d.finalised_at)], ['expires_on', 'Expires', (d) => day(d.expires_on)]]} />
        {from.body.total > 25 && <Pagination page={page} pageSize={25} total={from.body.total} totalPages={Math.ceil(from.body.total / 25)} onPage={setPage} onPageSize={() => {}} />}
      </>}
    </Loaded>
  );
}

export function NewDocument({ employeeId, typeCode, onClose }) {
  const library = useLoad('/hr/documents/library');
  const employees = useLoad('/hr/employees/options').data;
  const navigate = useNavigate();
  if (!library.data || !employees) return null;
  const { types, templates, clauses } = library.data;
  const fits = (row, v) => { const e = employees.find((x) => String(x.id) === String(v.employee_id ?? employeeId)); return !row.is_archived && (!row.category_ids?.length || !e || row.category_ids.map(Number).includes(Number(e.category_id))); };
  const current = (v) => types.find((t) => String(t.id) === String(v.type_id));
  // The list depends on the person, so each choice gets its own field.
  const typeField = { name: 'type_id', label: 'Document type', type: 'select', required: true, options: types.filter((t) => fits(t, { employee_id: employeeId })).map((t) => [t.id, t.name]) };
  const templateFields = types.map((t) => ({ name: `template_${t.id}`, label: 'Template', type: 'select', blank: 'Best match for the category', when: (v) => String(v.type_id) === String(t.id), options: templates.filter((x) => x.type_id === t.id && !x.is_archived).map((x) => [x.id, x.name]) }));
  const change = (v) => current(v)?.stage === 'change';
  const is = (...codes) => (v) => codes.includes(current(v)?.code);
  const optional = clauses.filter((c) => !c.is_mandatory && !c.is_archived);
  return (
    <FormDialog wide title="Create document" submit="Create draft" message="Draft created" onClose={onClose} initial={{ employee_id: employeeId, type_id: types.find((t) => t.code === typeCode)?.id }}
      fields={[
        ...(employeeId ? [] : [{ name: 'employee_id', label: 'Employee', type: 'select', required: true, options: employees.map((e) => [e.id, `${e.full_name} (${e.employee_code})`]) }]), typeField, ...templateFields,
        { name: 'effective_date', label: 'Effective date', type: 'date', when: change }, { name: 'new_designation', label: 'New designation', when: is('DESIGNATION_CHANGE', 'PROMOTION_LETTER'), hint: 'Empty uses the current one' }, { name: 'new_department', label: 'New department', when: is('DEPARTMENT_CHANGE'), hint: 'Empty uses the current one' }, { name: 'new_end_date', label: 'New end date', type: 'date', when: (v) => current(v)?.code.includes('EXTENSION') },
        { name: 'last_working_date', label: 'Last working date', type: 'date', when: (v) => current(v)?.stage === 'exit', hint: 'Empty uses the date from the exit' }, { name: 'notes', label: 'Text for {{notes}}', type: 'textarea', when: (v) => ['TERMINATION_LETTER', 'ASSET_HANDOVER_CERTIFICATE'].includes(current(v)?.code) },
        { name: 'nda', label: 'Include NDA terms', type: 'checkbox', when: (v) => current(v)?.stage === 'entry' }, { name: 'assets', label: 'Include asset terms', type: 'checkbox', when: (v) => current(v)?.stage === 'entry' },
        ...(optional.length ? [{ name: 'optional_clause_ids', label: 'Optional clauses to use (where the template has them)', type: 'checks', options: optional.map((c) => [c.id, c.title]), when: (v) => templates.some((t) => String(t.type_id) === String(v.type_id) && t.clause_ids.some((i) => optional.some((c) => Number(c.id) === Number(i)))) }] : []),
      ]}
      onSubmit={async (v, all) => {
        const values = Object.fromEntries(['effective_date', 'new_designation', 'new_department', 'new_end_date', 'last_working_date', 'notes'].filter((k) => v[k]).map((k) => [k, v[k]]));
        // Choosing "Include NDA terms" also picks its optional clause.
        const picked = [...(v.optional_clause_ids ?? []), ...optional.filter((c) => all[c.condition_key] === true).map((c) => c.id)];
        const { data } = await api.post('/hr/documents', { employee_id: employeeId ?? v.employee_id, type_id: v.type_id, template_id: v[`template_${v.type_id}`] || null, values, flags: { nda: Boolean(v.nda), assets: Boolean(v.assets) }, optional_clause_ids: [...new Set(picked.map(Number))] });
        navigate(`/hr/documents/${data.id}`);
      }} />
  );
}

export function Documents() {
  const [f, setF] = useState({ search: '', status: '', stage: '', employeeId: '' });
  const people = usePeople();
  const dialog = useDialog();
  const pick = (key, name, list) => <select aria-label={name} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })}><option value="">{name}</option>{list.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>;
  return (
    <Page wide title="Employee documents" actions={<Btn small={false} tone="primary" onClick={() => dialog.open('new')}>Create document</Btn>}>
      <Card>
        <div className="toolbar">
          <input type="search" className="search-input" placeholder="Search by title" aria-label="Search documents" value={f.search} onChange={(e) => setF({ ...f, search: e.target.value })} />
          {pick('employeeId', 'Everyone', people)}{pick('stage', 'All stages', [['entry', 'Joining'], ['change', 'Changes'], ['exit', 'Exit']])}{pick('status', 'All statuses', [['draft', 'Draft'], ['approved', 'Approved'], ['signing', 'Out for signature'], ['final', 'Finished'], ['void', 'Cancelled']])}
        </div>
        <DocumentList key={JSON.stringify(f)} {...f} />
      </Card>
      {dialog.is('new') && <NewDocument onClose={dialog.close} />}
    </Page>
  );
}

export function DocumentPage() {
  const { id } = useParams();
  const from = useLoad(`/hr/documents/${id}`);
  const navigate = useNavigate();
  const { globalHas } = useAuth();
  const [run, busy] = useAction();
  const dialog = useDialog();
  const [text, setText] = useState(null);
  const [stamp, setStamp] = useState(0);
  const url = `/hr/documents/${id}`;
  const refresh = async () => { setText(null); await from.reload(); setStamp((n) => n + 1); };
  const post = (path, body, message) => run(() => api.post(`${url}/${path}`, body ?? {}), message, refresh);
  return (
    <Loaded from={from}>
      {(d) => {
        const live = ['draft', 'approved'].includes(d.status);
        const act = (name, onClick, tone) => <Btn key={name} small={false} tone={tone} disabled={busy} onClick={onClick}>{name}</Btn>;
        return (
          <Page wide title={<span className="title-with-badges">{d.title} <Status value={d.status} />{d.document_status && <StatusBadge status={d.document_status} />}</span>} hint={<><Link to={`/hr/employees/${d.employee_id}`}>{d.employee_name}</Link>, {d.type_name}, version {d.version}</>}
            actions={<>
              {d.status === 'draft' && act('Approve', () => post('approve', {}, 'Approved'), 'primary')}
              {d.status === 'approved' && d.signing.required && globalHas('zoho_sign') && <>{act('Place fields first', () => run(() => api.post(`${url}/send`, { prepare_only: true }), null, (r) => navigate(`/documents/${r.data.document_id}/fields`)))}{act('Send for signature', () => post('send', {}, 'Sent for signature'), 'primary')}</>}
              {d.status === 'approved' && d.signing.required && act('Upload signed copy', () => dialog.open('manual'))}
              {d.status === 'approved' && !d.signing.required && act('Issue', () => dialog.open('issue'), 'primary')}
              {live && act('Signature settings', () => dialog.open('signing'))}
              {live && act('Cancel document', () => dialog.open('void'), 'danger-ghost')}
              {d.status === 'final' && act('Email to employee', () => run(() => api.post(`${url}/email`), null, (r) => dialog.open('emailed', r.data)))}
              {['final', 'void'].includes(d.status) && act('New version', () => run(() => api.post(`${url}/revise`), 'New version created', (r) => navigate(`/hr/documents/${r.data.id}`)))}
              <a className="btn btn-ghost" href={`/api${url}/pdf`}>Download PDF</a>
            </>}>
            {d.missing.length > 0 && <Alert tone="warning" title="Some details are missing">Replace these in the text before approving: {d.missing.map((m) => `{{${m}}}`).join(', ')}.</Alert>}
            {d.status === 'signing' && <Alert tone="info">Out for signature. Reminders, recall and status are on the <Link to={`/documents/${d.document_id}`}>signing request</Link>.</Alert>}
            {d.extension_id && d.status !== 'final' && <Alert tone="info">This belongs to an extension. The new terms apply once it is finished and the effective date has come.</Alert>}
            <div className="columns">
              {live && d.body !== null && (
                <Card title="Text" actions={<Btn tone="primary" disabled={busy || text === null || text === d.body} onClick={() => run(() => api.put(url, { body: text }), d.status === 'approved' ? 'Saved. Approve it again.' : 'Saved', refresh)}>Save text</Btn>}>
                  <textarea className="mono" rows={28} aria-label="Document text" value={text ?? d.body} onChange={(e) => setText(e.target.value)} />
                  <p className="hint"># title, ## heading, - bullet, **bold**, [[signature:employee]] and [[signature:company]]</p>
                </Card>
              )}
              <Card title={live ? 'Preview' : 'Document'}><iframe key={`${stamp}-${d.status}`} className="pdf-embed" title="Document preview" src={`/api${url}/pdf?disposition=inline`} /></Card>
            </div>
            <div className="columns">
              <Card title="Details"><Facts items={[['Created', formatDate(d.created_at)], ['Approved', formatDate(d.approved_at)], ['Finished', formatDate(d.finalised_at)], ['Expires', day(d.expires_on)], ['Signature', !d.signing.required ? 'Not needed' : d.signing.parties.map(label).join(d.signing.order === 'parallel' ? ' and ' : ', then ')], d.has_certificate && ['Completion certificate', <a key="c" href={`/api/documents/${d.document_id}/completion-certificate`}>Download</a>]]} />
                {d.versions.length > 1 && <><h3>Versions</h3><ul className="plain-list">{d.versions.map((v) => <li key={v.id}><Link to={`/hr/documents/${v.id}`}>Version {v.version}</Link><Status value={v.status} /></li>)}</ul></>}</Card>
              <Card title="History"><Table empty="No changes" rows={d.history} columns={[['created_at', 'When', (h) => formatDate(h.created_at)], ['note', 'What'], ['author', 'By', (h) => h.author ?? 'System'], ['pdf', 'PDF', (h) => (h.pdf_file_id ? <a href={`/api${url}/versions/${h.id}/pdf`}>Download</a> : '—')]]} /></Card>
            </div>
            {dialog.is('signing') && <FormDialog title="Signature settings" initial={signingInitial(d.signing)} fields={signingFields} onClose={dialog.close} onSaved={refresh} onSubmit={(v) => api.put(url, { signing: signingBody(v, d.signing.extra) })} />}
            {dialog.is('issue') && <FormDialog title="Issue document" submit="Issue" message="Issued" intro="The employee will see it in My documents." fields={[{ name: 'email', label: 'Also email it to the employee', type: 'checkbox', wide: true }]} onClose={dialog.close} onSaved={refresh} onSubmit={(v) => api.post(`${url}/finalise`, v)} />}
            {dialog.is('manual') && <FormDialog title="Upload the signed copy" submit="Finish document" intro="Use this when it was signed on paper, without Zoho Sign." fields={[{ name: 'manual_file_id', label: 'Signed PDF', type: 'file', purpose: 'signed_copy', wide: true }, { name: 'email', label: 'Also email it to the employee', type: 'checkbox' }]} onClose={dialog.close} onSaved={refresh} onSubmit={(v) => api.post(`${url}/finalise`, v)} />}
            {dialog.is('void') && <FormDialog title="Cancel this document" submit="Cancel document" message="Cancelled" fields={[{ name: 'reason', label: 'Reason', type: 'textarea', required: true }]} onClose={dialog.close} onSaved={refresh} onSubmit={(v) => api.post(`${url}/void`, v)} />}
            {dialog.is('emailed') && <Alert tone={dialog.item.sent ? 'success' : 'danger'} action={<button type="button" className="link-btn" onClick={dialog.close}>Close</button>}>{dialog.item.sent ? 'The mail server accepted the email. That is not proof it was delivered.' : 'The email was not sent. See Settings, Email.'}</Alert>}
          </Page>
        );
      }}
    </Loaded>
  );
}
