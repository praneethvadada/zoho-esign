import { useState } from 'react';
import { api } from '../../api/client.js';
import { Btn, Card, Facts, Form, FormDialog, Loaded, Page, Status, Table, Tabs, label, options, useAction, useDialog, useLoad, useMasters, usePeople } from '../../components/kit.jsx';
import { Alert, Pagination } from '../../components/ui.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import { formatDate } from '../../lib/format.js';
import { Changes } from '../hr/Employees.jsx';

export function Features() {
  const from = useLoad('/hr/features');
  const masters = useMasters();
  const people = usePeople();
  const { refreshUser } = useAuth();
  const [run, busy] = useAction();
  const dialog = useDialog();
  const categories = options(masters?.employment_categories);
  const after = async () => { await Promise.all([from.reload(), refreshUser()]); };
  const item = dialog.item;
  const body = (f, patch) => ({ enabled: f.enabled, category_ids: f.category_ids, employee_overrides: f.employee_overrides, ...patch });
  return (
    <Page title="Features" hint="On: the feature appears for everyone who is eligible. Off: its menus, pages and actions stop for everyone, and its records are kept.">
      <Card>
        <Loaded from={from}>
          {(rows) => <Table rowKey={(f) => f.key} rows={rows} columns={[['name', 'Feature', (f) => <><strong>{f.name}</strong><div className="cell-sub">{f.hint}</div></>],
            ['who', 'Eligible', (f) => <>{f.category_ids ? categories.filter(([v]) => f.category_ids.map(Number).includes(Number(v))).map(([, t]) => t).join(', ') : 'Everyone'}{Object.keys(f.employee_overrides).length > 0 && <div className="cell-sub">{Object.keys(f.employee_overrides).length} individual exception(s)</div>}</>],
            ['enabled', 'On', (f) => <input type="checkbox" role="switch" aria-label={f.name} checked={f.enabled} disabled={busy} onChange={(e) => run(() => api.put(`/hr/features/${f.key}`, body(f, { enabled: e.target.checked })), `${f.name} is ${e.target.checked ? 'on' : 'off'}`, after)} />], ['act', '', (f) => <Btn onClick={() => dialog.open('who', f)}>Eligibility</Btn>]]} />}
        </Loaded>
      </Card>
      {dialog.is('who') && <FormDialog wide title={`Who can use ${item.name}`} initial={{ category_ids: item.category_ids ?? [], allow: Object.entries(item.employee_overrides).filter(([, v]) => v).map(([k]) => k), deny: Object.entries(item.employee_overrides).filter(([, v]) => !v).map(([k]) => k) }}
        fields={[{ name: 'category_ids', label: 'Categories (none ticked = all)', type: 'checks', options: categories }, { name: 'allow', label: 'Always allow these people', type: 'checks', options: people }, { name: 'deny', label: 'Never for these people', type: 'checks', options: people }]} onClose={dialog.close} onSaved={after}
        onSubmit={(v) => api.put(`/hr/features/${item.key}`, body(item, { category_ids: v.category_ids, employee_overrides: { ...Object.fromEntries(v.allow.map((id) => [id, true])), ...Object.fromEntries(v.deny.map((id) => [id, false])) } }))} />}
    </Page>
  );
}

const STEPS = { manager: 'Manager', hr: 'HR', admin: 'Administrator' };
const FLOWS = [['leave', 'Leave', ['', 'manager', 'hr', 'manager,hr']], ['expense', 'Expense claims', ['', 'manager', 'hr', 'manager,hr', 'manager,hr,admin']], ['extension', 'Extensions', ['', 'hr', 'admin']], ['payroll', 'Payroll', ['', 'hr', 'admin']]];
export function Workflows() {
  const approvals = useLoad('/hr/settings/approvals');
  const reminders = useLoad('/hr/settings/reminders');
  const toast = useToast();
  const number = (name, text, hint) => ({ name, label: text, type: 'number', min: 0, maxValue: 365, hint });
  return (
    <Page title="Approvals and reminders">
      <Loaded from={approvals}>
        {(a) => <Card title="Who approves"><Form initial={Object.fromEntries(FLOWS.map(([k]) => [k, a[k].join(',')]))} fields={FLOWS.map(([name, text, choices]) => ({ name, label: text, type: 'select', noBlank: true, options: [...new Set([...choices, a[name].join(',')])].map((c) => [c, c ? c.split(',').map((s) => STEPS[s]).join(', then ') : 'No approval needed']) }))} onSubmit={async (v) => { await api.put('/hr/settings/approvals', Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x ? x.split(',') : []]))); toast.success('Saved. New requests use this.'); }} />
          <p className="hint">HR can always decide for an absent manager. Requests from people without a manager go to HR.</p></Card>}
      </Loaded>
      <Loaded from={reminders}>
        {(r) => <Card title="Reminders"><Form initial={r} fields={[number('joining_days', 'Before a joining date (days)', '0 switches a reminder off'), number('probation_days', 'Before probation ends (days)'), number('end_date_days', 'Before an end date (days)'), number('document_expiry_days', 'Before a document expires (days)'), number('certificate_expiry_days', 'Before a training certificate expires (days)'), number('profile_every_days', 'Invitation or incomplete profile, every (days)'), number('approvals_every_days', 'Waiting approvals, every (days)'), number('exit_every_days', 'Exit clearance, asset return and extensions, every (days)'), { name: 'timesheet', label: 'Timesheets not submitted', type: 'checkbox' }, { name: 'attendance', label: 'Attendance not marked (to managers)', type: 'checkbox' }]} onSubmit={async (v) => { await api.put('/hr/settings/reminders', v); toast.success('Saved'); }} />
          <p className="hint">Signature reminders are set on each document type.</p></Card>}
      </Loaded>
    </Page>
  );
}

export function EmailSettings() {
  const { can } = useAuth();
  const [tab, setTab] = useState('templates');
  return (
    <Page wide title="Email">
      <Tabs value={tab} onChange={setTab} tabs={[['templates', 'Templates'], ['log', 'Log'], can('system:manage') && ['smtp', 'Mail server']]} />
      {tab === 'templates' && <EmailTemplates />}
      {tab === 'log' && <EmailLog />}
      {tab === 'smtp' && <MailServer />}
    </Page>
  );
}
function EmailTemplates() {
  const from = useLoad('/hr/email-templates');
  const dialog = useDialog();
  const item = dialog.item;
  return (
    <Card>
      <Loaded from={from}>{(rows) => <Table rows={rows} columns={[['name', 'Email'], ['subject', 'Subject'], ['act', '', (t) => <Btn onClick={() => dialog.open('edit', t)}>Edit</Btn>]]} />}</Loaded>
      <p className="hint">Emails that Zoho Sign sends itself are edited in Zoho Sign.</p>
      {dialog.is('edit') && <FormDialog wide title={item.name} initial={item} intro={`Placeholders: ${item.placeholders.map((p) => `{{${p}}}`).join(' ')}`} fields={[{ name: 'subject', label: 'Subject', required: true, wide: true }, { name: 'body', label: 'Message', type: 'textarea', rows: 12, required: true }]} onClose={dialog.close} onSaved={from.reload} onSubmit={(v) => api.put(`/hr/email-templates/${item.id}`, v)} />}
    </Card>
  );
}
function EmailLog() {
  const [q, setQ] = useState({ search: '', status: '', page: 1 });
  const from = useLoad(`/hr/email-logs?${new URLSearchParams({ page: q.page, pageSize: 25, ...(q.search && { search: q.search }), ...(q.status && { status: q.status }) })}`);
  return (
    <Card>
      <div className="toolbar"><input type="search" className="search-input" aria-label="Search the log" placeholder="Search by address or subject" value={q.search} onChange={(e) => setQ({ ...q, search: e.target.value, page: 1 })} /><select aria-label="Status" value={q.status} onChange={(e) => setQ({ ...q, status: e.target.value, page: 1 })}><option value="">All</option><option value="accepted">Accepted by mail server</option><option value="failed">Failed</option><option value="skipped">Not sent (email not set up)</option></select></div>
      <Loaded from={from}>{(rows) => <><Table empty="No emails" rows={rows} columns={[['created_at', 'When', (l) => formatDate(l.created_at)], ['recipient', 'To', (l) => <>{l.recipient}<div className="cell-sub">{l.employee_name}</div></>], ['subject', 'Subject'], ['status', 'Status', (l) => <><Status value={l.status} text={l.status === 'skipped' ? 'Not sent' : undefined} />{l.failure_reason && <div className="cell-sub">{l.failure_reason}</div>}{l.next_retry_at && <div className="cell-sub">Tries again {formatDate(l.next_retry_at)}</div>}</>], ['attempts', 'Tries']]} /><Pagination page={q.page} pageSize={25} total={from.body.total} totalPages={Math.max(1, Math.ceil(from.body.total / 25))} onPage={(page) => setQ({ ...q, page })} onPageSize={() => {}} /></>}</Loaded>
      <p className="hint">Accepted means the mail server took the message. It is not proof of delivery.</p>
    </Card>
  );
}
function MailServer() {
  const from = useLoad('/hr/smtp');
  const { user } = useAuth();
  const toast = useToast();
  return (
    <Loaded from={from}>
      {(s) => <>
        {!s.configured && <Alert tone="warning" title="Email is not set up">Set SMTP_HOST, SMTP_USER, SMTP_PASSWORD and MAIL_FROM_EMAIL on the server and restart it. Until then nobody can sign in with a code.</Alert>}
        <Card title="Mail server"><Facts items={[['Server', s.host], ['Port', s.port], ['Account', s.user], ['Emails come from', s.from]]} /><p className="hint">These are set on the server. The password is never shown here.</p></Card>
        {s.configured && <Card title="Send a test"><Form submit="Send test email" initial={{ to: user.email }} fields={[{ name: 'to', label: 'To', type: 'email', required: true }]} onSubmit={async (v) => { await api.post('/hr/smtp/test', v); toast.success('The mail server accepted it. Check the inbox.'); }} /></Card>}
      </>}
    </Loaded>
  );
}

export function CompanySettings() {
  const from = useLoad('/hr/settings/company');
  const toast = useToast();
  return (
    <Page title="Company"><Loaded from={from}>{(c) => <Card><Form initial={c} fields={[{ heading: 'Shown on letters and payslips' }, { name: 'name', label: 'Company name', required: true, wide: true }, { name: 'address', label: 'Address', type: 'textarea', rows: 2 }, { name: 'website', label: 'Website' }, { name: 'employee_code_prefix', label: 'Employee ID prefix', required: true }, { heading: 'Who signs for the company' }, { name: 'signatory_name', label: 'Name' }, { name: 'signatory_designation', label: 'Designation' }, { name: 'signatory_email', label: 'Email', type: 'email', hint: 'Signing requests for the company go here' }, { heading: 'Sign-in' }, { name: 'password_login', label: 'Allow passwords as well as emailed codes (administrators can always use one)', type: 'checkbox', wide: true }]} onSubmit={async (v) => { await api.put('/hr/settings/company', v); toast.success('Saved'); }} /></Card>}</Loaded></Page>
  );
}

export function AuditLog() {
  const [q, setQ] = useState({ search: '', from: '', to: '', page: 1 });
  const from = useLoad(`/hr/audit?${new URLSearchParams({ pageSize: 50, ...Object.fromEntries(Object.entries(q).filter(([, v]) => v)) })}`);
  const set = (k) => (e) => setQ({ ...q, [k]: e.target.value, page: 1 });
  return (
    <Page wide title="Audit log" hint="Nobody can change or remove entries here.">
      <Card>
        <div className="toolbar"><input type="search" className="search-input" aria-label="Search" placeholder="Search by person or action" value={q.search} onChange={set('search')} /><label className="inline-label">From <input type="date" value={q.from} onChange={set('from')} /></label><label className="inline-label">To <input type="date" value={q.to} onChange={set('to')} /></label></div>
        <Loaded from={from}>{(rows) => <><Table empty="Nothing matches" rows={rows} columns={[['created_at', 'When', (a) => formatDate(a.created_at)], ['user_name', 'Who', (a) => <>{a.user_name ?? 'System'}<div className="cell-sub">{a.ip_address}</div></>], ['action', 'What', (a) => label(a.action.replace('.', ' '))], ['employee_name', 'About', (a) => a.employee_name ?? `${label(a.entity_type)} ${a.entity_id ?? ''}`], ['x', 'Before → after', (a) => <Changes row={a} />], ['reason', 'Reason']]} /><Pagination page={q.page} pageSize={50} total={from.body.total} totalPages={Math.max(1, Math.ceil(from.body.total / 50))} onPage={(page) => setQ({ ...q, page })} onPageSize={() => {}} /></>}</Loaded>
      </Card>
    </Page>
  );
}
