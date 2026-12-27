import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../../api/client.js';
import { Btn, Card, Dialog, Facts, Form, FormDialog, Loaded, Page, Status, Table, Tabs, day, fileUrl, label, money, options, today, useAction, useDialog, useLoad, useMasters, usePeople } from '../../components/kit.jsx';
import { Alert, Pagination } from '../../components/ui.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { formatDate, timeAgo } from '../../lib/format.js';
import { DocumentList, NewDocument } from './Documents.jsx';
import { StartExit, StartExtension } from './Exits.jsx';
import { LeaveRecord } from './Leave.jsx';

export const WEEKDAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']];
export const STATUSES = [['pre_joining', 'Joining soon'], ['active', 'Active'], ['on_notice', 'On notice'], ['exited', 'Left']];

export function Employees({ team }) {
  const [q, setQ] = useState({ search: '', status: 'current', category_id: '', department_id: '', page: 1, pageSize: 25 });
  const from = useLoad(`/hr/employees?${new URLSearchParams(Object.entries(q).filter(([, v]) => v))}`);
  const masters = useMasters();
  const dialog = useDialog();
  const set = (patch) => setQ((s) => ({ ...s, page: 1, ...patch }));
  const pick = (key, name, list) => <select aria-label={name} value={q[key]} onChange={(e) => set({ [key]: e.target.value })}><option value="">{name}</option>{list.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>;
  return (
    <Page wide title={team ? 'Team members' : 'Employees'} actions={!team && <><a className="btn btn-ghost" href="/api/hr/employees/export">Export to Excel</a><Btn small={false} onClick={() => dialog.open('import')}>Import from Excel</Btn><Link className="btn btn-primary" to="/hr/employees/new">Add employee</Link></>}>
      <Card>
        <div className="toolbar">
          <input className="search-input" type="search" placeholder="Search by name, email or ID" aria-label="Search employees" value={q.search} onChange={(e) => set({ search: e.target.value })} />
          <select aria-label="Status" value={q.status} onChange={(e) => set({ status: e.target.value })}><option value="current">Current people</option><option value="">Everyone</option>{STATUSES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
          {pick('category_id', 'All categories', options(masters?.employment_categories))}{pick('department_id', 'All departments', options(masters?.departments))}
        </div>
        <Loaded from={from}>
          {(rows) => (
            <>
              <Table empty="No one matches" rows={rows} columns={[['full_name', 'Name', (e) => <><Link className="doc-link" to={`${team ? '/team/people' : '/hr/employees'}/${e.id}`}>{e.full_name}</Link><div className="cell-sub">{e.employee_code}, {e.email}</div></>], ['designation', 'Designation'], ['department', 'Department'], ['category', 'Category'], ['joining_date', 'Joined', (e) => day(e.joining_date)], ['end_date', 'Ends', (e) => day(e.end_date)], ['status', 'Status', (e) => <Status value={e.status} text={STATUSES.find((s) => s[0] === e.status)[1]} />]]} />
              <Pagination page={q.page} pageSize={q.pageSize} total={from.body.total} totalPages={Math.max(1, Math.ceil(from.body.total / q.pageSize))} onPage={(page) => set({ page })} onPageSize={(pageSize) => set({ pageSize })} />
            </>
          )}
        </Loaded>
      </Card>
      {dialog.is('import') && <ImportDialog onClose={dialog.close} onDone={from.reload} />}
    </Page>
  );
}

function ImportDialog({ onClose, onDone }) {
  const [file, setFile] = useState(null);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  async function send(dryRun) {
    setBusy(true);
    const form = new FormData();
    form.append('dry_run', String(dryRun));
    form.append('file', file);
    try {
      // Row problems come back with status 422 and a list, so read the response directly.
      const res = await fetch('/api/hr/employees/import', { method: 'POST', body: form, headers: { 'X-Requested-With': 'XMLHttpRequest' } });
      const body = await res.json();
      setResult({ message: body.error?.message, ...body.data });
      if (res.status === 201) onDone();
    } catch {
      setResult({ message: 'The file could not be sent. Try again.' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog wide title="Import employees" onClose={onClose}>
      <p>Fill in the <a href="/api/hr/employees/export?template=1">Excel template</a>. Categories, departments and designations must already exist. If any row has a problem, nobody is added.</p>
      <input type="file" accept=".xlsx" aria-label="Excel file" onChange={(e) => { setFile(e.target.files[0] ?? null); setResult(null); }} />
      {result?.message && <Alert tone="danger">{result.message}</Alert>}
      {result?.errors?.length > 0 && <Table rows={result.errors} rowKey={(r) => r.row} columns={[['row', 'Row'], ['problems', 'Problems', (r) => r.problems.join('. ')]]} />}
      {result && !result.message && <Alert tone="success">{result.created ? `${result.created} employees added. Activate their accounts from their profiles.` : `${result.valid} rows are ready to import.`}</Alert>}
      <div className="form-actions"><Btn small={false} onClick={onClose}>Close</Btn><Btn small={false} disabled={!file || busy} onClick={() => send(true)}>Check file</Btn><Btn small={false} tone="primary" disabled={!file || busy || Boolean(result?.message) || Boolean(result?.created)} onClick={() => send(false)}>Import</Btn></div>
    </Dialog>
  );
}

// --- Forms -------------------------------------------------------------------
export const compensationFields = ({ joining, hasStipend = true } = {}) => {
  const paid = (v) => v.is_applicable;
  return [
    { name: 'is_applicable', label: 'This person is paid', type: 'checkbox', wide: true },
    { name: 'comp_type', label: 'Type', type: 'select', noBlank: true, when: paid, options: [['salary', 'Salary'], ...(hasStipend ? [['stipend', 'Stipend']] : [])] },
    { name: 'amount', label: 'Amount (₹)', type: 'number', min: 0, step: 0.01, required: true, when: paid },
    { name: 'frequency', label: 'Paid', type: 'select', noBlank: true, when: paid, options: [['monthly', 'Monthly'], ['weekly', 'Weekly'], ['daily', 'Per day'], ['hourly', 'Per approved hour'], ['one_time', 'One time']] },
    ...(joining ? [] : [{ name: 'effective_from', label: 'From', type: 'date', required: true }, { name: 'effective_to', label: 'Until', type: 'date', hint: 'Empty: until changed' }]),
    { name: 'attendance_based', label: 'Absence reduces pay', type: 'checkbox', when: paid }, { name: 'unpaid_leave_deduction', label: 'Unpaid leave reduces pay', type: 'checkbox', when: paid }, { name: 'timesheet_based', label: 'Timesheets HR marks unpaid reduce pay', type: 'checkbox', when: paid },
    { name: 'overtime_rate', label: 'Overtime (₹ per hour)', type: 'number', min: 0, step: 0.01, when: paid, hint: 'Empty: no overtime pay' }, { name: 'payment_method', label: 'Payment method', when: paid, suggest: ['Bank transfer', 'UPI', 'Cheque', 'Cash'] },
    { name: 'allowances', label: 'Allowances', type: 'textarea', rows: 3, when: paid, hint: 'One per line: Internet: 500, or HRA: 40%. Add "up to 1800" for a limit, or "full" to pay it in full in a part month.' },
    { name: 'deductions', label: 'Deductions', type: 'textarea', rows: 3, when: paid, hint: 'Same format, e.g. PF: 12% up to 1800. Enter statutory deductions as your accountant advises.' },
    ...(joining ? [] : [{ name: 'status', label: 'Status', type: 'select', noBlank: true, when: paid, options: [['active', 'Active'], ['hold', 'On hold'], ['suspended', 'Suspended']] }, { name: 'reason', label: 'Reason', type: 'textarea', rows: 2 }]),
  ];
};
export const compensationDefaults = { is_applicable: true, comp_type: 'salary', frequency: 'monthly', attendance_based: true, unpaid_leave_deduction: true, status: 'active' };
const itemsText = (items) => (items ?? []).map((i) => `${i.label}: ${i.value}${i.kind === 'percent' ? '%' : ''}${i.cap ? ` up to ${i.cap}` : ''}${i.prorate === false ? ' full' : ''}`).join('\n');
/** "HRA: 40% up to 5000" lines to records. Throws a message naming the line it cannot read. */
function parseItems(text, name) {
  return String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
    const m = line.match(/^(.+?)\s*:\s*₹?\s*([\d,]+(?:\.\d+)?)\s*(%)?(?:\s+up to\s+₹?\s*([\d,]+(?:\.\d+)?))?(\s+full)?$/i);
    if (!m) throw new Error(`${name}: cannot read "${line}". Write it like "Internet: 500" or "PF: 12% up to 1800".`);
    const number = (s) => Number(s.replace(/,/g, ''));
    return { label: m[1], kind: m[3] ? 'percent' : 'fixed', value: number(m[2]), cap: m[4] ? number(m[4]) : null, prorate: !m[5] };
  });
}
export const compensationBody = (v) => ({ ...v, comp_type: v.comp_type ?? 'salary', overtime_rate: v.overtime_rate || null, allowances: parseItems(v.allowances, 'Allowances'), deductions: parseItems(v.deductions, 'Deductions') });
export const compensationInitial = (c) => (c ? { ...c, effective_from: today(), effective_to: '', reason: '', allowances: itemsText(c.allowances), deductions: itemsText(c.deductions) } : { ...compensationDefaults, effective_from: today() });

const workFields = (m, people) => [
  { name: 'category_id', label: 'Employment category', type: 'select', required: true, options: options(m.employment_categories) }, { name: 'department_id', label: 'Department', type: 'select', required: true, options: options(m.departments) },
  { name: 'designation_id', label: 'Designation', type: 'select', required: true, options: options(m.designations) }, { name: 'branch_id', label: 'Work location', type: 'select', blank: 'Not set', options: options(m.branches) },
  { name: 'joining_date', label: 'Joining date', type: 'date', required: true }, { name: 'end_date', label: 'End date', type: 'date', hint: 'Empty for open-ended employment' },
  { name: 'probation_end_date', label: 'Probation ends', type: 'date', hint: 'Empty uses the category policy when adding' }, { name: 'working_hours', label: 'Hours per day', type: 'number', min: 0.5, step: 0.5, hint: 'Empty uses the category policy' },
  { name: 'work_days', label: 'Working days (only to differ from the shift)', type: 'checks', options: WEEKDAYS }, { name: 'manager_ids', label: 'Managers', type: 'checks', options: people }, { name: 'team_lead_ids', label: 'Team Leads', type: 'checks', options: people },
];
const basicFields = [{ name: 'full_name', label: 'Full name', required: true, max: 150 }, { name: 'email', label: 'Email (used to sign in)', type: 'email', required: true }, { name: 'phone', label: 'Phone', type: 'tel', required: true }, { name: 'address', label: 'Address', type: 'textarea', rows: 2 }];
const clean = (v) => ({ ...v, work_days: v.work_days?.length ? v.work_days : null, working_hours: v.working_hours || null });

export function EmployeeForm() {
  const masters = useMasters();
  const people = usePeople();
  const { globalHas } = useAuth();
  const navigate = useNavigate();
  if (!masters) return <Loaded from={{ data: null }} />;
  const pay = compensationFields({ joining: true, hasStipend: globalHas('stipend') });
  const payKeys = pay.map((f) => f.name);
  return (
    <Page title="Add employee" hint="They can be invited now, before the joining date, or later.">
      <Card>
        <Form submit="Add employee" initial={{ ...compensationDefaults, joining_date: today(), onboarding_mode: 'esign', activate: true, manager_ids: [], team_lead_ids: [] }} onCancel={() => navigate('/hr/employees')}
          fields={[{ heading: 'Personal' }, ...basicFields, { name: 'photo_file_id', label: 'Photo', type: 'file', purpose: 'photo' }, { name: 'employee_code', label: 'Employee ID', hint: 'Empty: created automatically' }, { heading: 'Employment' }, ...workFields(masters, people), { name: 'shift_id', label: 'Shift', type: 'select', blank: 'Not set', options: options(masters.shifts) },
            { heading: 'Compensation' }, ...pay, { heading: 'Onboarding' }, { name: 'onboarding_mode', label: 'Joining documents', type: 'select', noBlank: true, options: [['esign', 'Signed electronically'], ['manual', 'Without e-signature']] }, { name: 'activate', label: 'Send the account invitation now', type: 'checkbox' }]}
          onSubmit={async (v) => {
            const compensation = compensationBody(Object.fromEntries(payKeys.map((k) => [k, v[k]])));
            const { data } = await api.post('/hr/employees', { ...clean(Object.fromEntries(Object.entries(v).filter(([k]) => !payKeys.includes(k)))), compensation });
            navigate(`/hr/employees/${data.id}`);
          }} />
      </Card>
    </Page>
  );
}

// --- Profile -----------------------------------------------------------------
const list = (rows) => (rows?.length ? rows.map((r) => r.full_name).join(', ') : null);
export function PersonalFacts({ e }) {
  return (
    <div className="columns">
      <Card title="Contact"><Facts items={[['Email', e.email], ['Phone', e.phone], ['Address', e.address], ['Date of birth', day(e.date_of_birth)], ['Gender', e.gender]]} />{e.photo_file_id && <img src={fileUrl(e.photo_file_id)} alt={`${e.full_name}`} width="96" />}</Card>
      <Card title="Bank and PAN"><Facts items={[['Account name', e.bank?.account_name], ['Account number', e.bank?.account_number], ['IFSC', e.bank?.ifsc], ['Bank', e.bank?.bank_name], ['PAN', e.pan]]} /></Card>
      <Card title="Emergency contacts"><Table empty="None recorded" rows={e.emergency_contacts} columns={[['name', 'Name'], ['relationship', 'Relationship'], ['phone', 'Phone']]} /></Card>
      <Card title="Education"><Table empty="None recorded" rows={e.education} columns={[['qualification', 'Qualification'], ['institution', 'Institution'], ['year_completed', 'Year'], ['grade', 'Grade']]} /></Card>
    </div>
  );
}
export function WorkFacts({ e }) {
  return (
    <div className="columns">
      <Card title="Employment"><Facts items={[['Employee ID', e.employee_code], ['Designation', e.designation], ['Department', e.department], ['Category', e.category], ['Location', e.location], ['Managers', list(e.managers)], ['Team Leads', list(e.team_leads)], ['Joined', day(e.joining_date)], ['Ends', day(e.end_date)], e.original_end_date && e.original_end_date !== e.end_date && ['Original end', day(e.original_end_date)], ['Probation ends', day(e.probation_end_date)], ['Probation confirmed', day(e.probation_confirmed_on)], e.exit_date && ['Last working day', day(e.exit_date)]]} /></Card>
      <Card title="Shifts"><Table empty="No shift assigned" rows={e.shifts} columns={[['name', 'Shift', (s) => <>{s.name}{s.is_temporary ? <span className="cell-sub"> temporary</span> : null}</>], ['start_date', 'From', (s) => day(s.start_date)], ['end_date', 'Until', (s) => day(s.end_date)]]} /></Card>
      <Card title="Skills"><Table empty="None recorded" rows={e.skills} columns={[['name', 'Skill'], ['level', 'Level']]} /></Card>
      {e.team.length > 0 && <Card title="Reports to them"><p>{list(e.team)}</p></Card>}
    </div>
  );
}
export function CompensationTable({ rows }) {
  return <Table empty="Not recorded" rows={rows} columns={[['comp_type', 'Type', (c) => (c.is_applicable ? label(c.comp_type) : 'Not paid')], ['amount', 'Amount', (c) => (c.is_applicable ? `${money(c.amount)} ${label(c.frequency).toLowerCase()}` : '—')], ['effective_from', 'From', (c) => day(c.effective_from)], ['effective_to', 'Until', (c) => day(c.effective_to)], ['allowances', 'Allowances', (c) => <span className="pre-wrap">{itemsText(c.allowances) || '—'}</span>], ['deductions', 'Deductions', (c) => <span className="pre-wrap">{itemsText(c.deductions) || '—'}</span>], ['status', 'Status', (c) => <Status value={c.status} />], ['reason', 'Reason']]} />;
}
export function HistoryTable({ rows }) {
  return <Table empty="No history" rows={rows} columns={[['effective_from', 'From', (r) => day(r.effective_from)], ['kind', 'Event', (r) => label(r.kind)], ['terms', 'Terms', (r) => `${r.terms.designation}, ${r.terms.department}, ${r.terms.category}${r.terms.end_date ? `, until ${day(r.terms.end_date)}` : ''}${r.terms.manager?.length ? `, reports to ${r.terms.manager.join(', ')}` : ''}`], ['reason', 'Reason']]} />;
}
const showValue = (v) => (v === null || v === undefined || v === '' ? '(empty)' : typeof v === 'object' ? JSON.stringify(v) : String(v));
export function Changes({ row }) {
  const keys = [...new Set([...Object.keys(row.old_value ?? {}), ...Object.keys(row.new_value ?? {})])];
  if (!keys.length) return '—';
  return <details><summary>{keys.map(label).join(', ').slice(0, 80)}</summary>{keys.map((k) => <div key={k} className="small pre-wrap"><strong>{label(k)}:</strong> {row.old_value && k in row.old_value ? `${showValue(row.old_value[k])} → ` : ''}{showValue(row.new_value?.[k])}</div>)}</details>;
}

const POLICY = [
  { name: 'working_hours', label: 'Hours per day', type: 'number', step: 0.5 }, { name: 'probation_days', label: 'Probation (days)', type: 'number' }, { name: 'notice_days', label: 'Notice (days)', type: 'number' },
  { name: 'payroll_divisor', label: 'One day of monthly pay is', type: 'select', noBlank: true, options: [['calendar_days', 'Amount ÷ days in the month'], ['working_days', 'Amount ÷ working days in the month'], ['fixed', 'Amount ÷ a fixed number']] }, { name: 'payroll_fixed_days', label: 'Fixed number of days', type: 'number', when: (v) => v.payroll_divisor === 'fixed' },
  { name: 'timesheet_frequency', label: 'Timesheet', type: 'select', noBlank: true, options: [['daily', 'Daily'], ['weekly', 'Weekly']] }, { name: 'timesheet_hours', label: 'Timesheet hours per day', type: 'number', step: 0.5 }, { name: 'timesheet_deadline_days', label: 'Submit within (days)', type: 'number' }, { name: 'timesheet_correction_days', label: 'Late or corrected until (extra days)', type: 'number' },
  { name: 'timesheet_required', label: 'Timesheets are required', type: 'checkbox' }, { name: 'timesheet_needs_times', label: 'Start and end times are required', type: 'checkbox' }, { name: 'timesheet_needs_attachment', label: 'An attachment is required', type: 'checkbox' }, { name: 'attendance_required', label: 'Attendance is required', type: 'checkbox' }, { name: 'extension_allowed', label: 'Extension is allowed', type: 'checkbox' },
];
export { POLICY };

export function EmployeePage({ team }) {
  const { id } = useParams();
  const from = useLoad(`/hr/employees/${id}`);
  const [tab, setTab] = useState('work');
  const dialog = useDialog();
  const [run, busy] = useAction();
  const masters = useMasters();
  const people = usePeople(!team);
  const { globalHas } = useAuth();
  const base = `/hr/employees/${id}`;
  return (
    <Loaded from={from}>
      {(e) => {
        const hr = e.relation === 'hr' && !team;
        const put = (body) => api.put(base, body);
        const common = { onClose: dialog.close, onSaved: from.reload };
        const gone = e.status === 'exited';
        return (
          <Page wide title={<span className="title-with-badges">{e.full_name} <Status value={e.status} text={STATUSES.find((s) => s[0] === e.status)[1]} /></span>} hint={`${e.employee_code}, ${e.designation}, ${e.department}`}
            actions={hr && !gone && <>
              {!e.login?.is_active ? <Btn small={false} tone="primary" disabled={busy} onClick={() => run(() => api.post(`${base}/activate`), null, (r) => { from.reload(); if (!r.data.sent) dialog.open('noemail'); })}>Activate and invite</Btn> : !e.login.last_login_at && <Btn small={false} disabled={busy} onClick={() => run(() => api.post(`${base}/activate`), 'Invitation requested', from.reload)}>Send invitation again</Btn>}
              <Btn small={false} onClick={() => dialog.open('document')}>Create document</Btn>
              {e.status !== 'on_notice' && <Btn small={false} onClick={() => dialog.open('extend')}>Extend</Btn>}
              {e.status !== 'on_notice' && globalHas('exit_management') && <Btn small={false} tone="danger-ghost" onClick={() => dialog.open('exit')}>End engagement</Btn>}
            </>}>
            {hr && <Tabs value={tab} onChange={setTab} tabs={[['work', 'Employment'], ['personal', 'Personal'], ['pay', 'Compensation'], globalHas('leave') && ['leave', 'Leave'], ['documents', 'Documents'], ['onboarding', 'Onboarding'], ['policy', 'Policy'], ['history', 'History']]} />}
            {tab === 'work' && <>
              {hr && !gone && <div className="header-actions"><Btn onClick={() => dialog.open('work')}>Edit employment</Btn><Btn onClick={() => dialog.open('shift')}>Assign shift</Btn>{e.probation_end_date && !e.probation_confirmed_on && <Btn onClick={() => dialog.open('probation')}>Confirm probation</Btn>}</div>}
              <WorkFacts e={e} />
            </>}
            {hr && tab === 'personal' && <><div className="header-actions"><Btn onClick={() => dialog.open('basic')}>Edit personal details</Btn></div>{e.missing_profile.length > 0 && <Alert tone="info" title="Profile is not complete">Still needed: {e.missing_profile.join(', ')}. The employee can add these in My profile.</Alert>}<PersonalFacts e={e} />{e.additional_info && <Card title="Additional information"><p className="pre-wrap">{e.additional_info}</p></Card>}</>}
            {hr && tab === 'pay' && <Card title="Compensation history" actions={!gone && <Btn tone="primary" onClick={() => dialog.open('pay')}>{e.compensation.length ? 'Revise' : 'Set compensation'}</Btn>}><CompensationTable rows={e.compensation} /></Card>}
            {hr && tab === 'leave' && <LeaveRecord employeeId={id} hr />}
            {hr && tab === 'documents' && <Card title="Documents"><DocumentList employeeId={id} /></Card>}
            {hr && tab === 'onboarding' && (
              <Card title="Joining checklist" actions={!e.onboarding_completed_at && <><Btn onClick={() => dialog.open('task')}>Add task</Btn><Btn tone="primary" disabled={busy} onClick={() => run(() => api.post(`${base}/complete-onboarding`), 'Onboarding completed', from.reload)}>Complete onboarding</Btn></>}>
                <Facts items={[['Joining documents', e.onboarding_mode === 'esign' ? 'Signed electronically' : 'Without e-signature'], ['Login', e.login?.is_active ? `Active, last used ${e.login.last_login_at ? timeAgo(e.login.last_login_at) : 'never'}` : 'Not active'], ['Completed', formatDate(e.onboarding_completed_at)]]} />
                <ul className="plain-list">{e.onboarding_tasks.map((t) => <li key={t.id}><label className="checkbox-row"><input type="checkbox" checked={Boolean(t.done_at)} disabled={busy} onChange={(x) => run(() => api.put(`${base}/tasks/${t.id}`, { done: x.target.checked }), null, from.reload)} /> {t.title}</label><span className="muted small">{t.done_at && formatDate(t.done_at)}</span></li>)}</ul>
              </Card>
            )}
            {hr && tab === 'policy' && <Card title="Policy" actions={<Btn onClick={() => dialog.open('policy')}>Override for this person</Btn>}><Facts items={POLICY.filter((f) => !f.when || f.when(e.policy)).map((f) => [f.label, <>{f.type === 'checkbox' ? (e.policy[f.name] ? 'Yes' : 'No') : f.options ? f.options.find(([v]) => v === e.policy[f.name])?.[1] : e.policy[f.name]}{e.policy_overrides && f.name in e.policy_overrides && <span className="badge badge-info">Personal</span>}</>])} /></Card>}
            {hr && tab === 'history' && <><Card title="Employment history"><HistoryTable rows={e.employment_history} /></Card><Card title="Changes"><Table rows={e.changes} columns={[['created_at', 'When', (c) => formatDate(c.created_at)], ['action', 'What', (c) => label(c.action.replace('.', ' '))], ['user_name', 'By', (c) => c.user_name ?? 'System'], ['x', 'Before → after', (c) => <Changes row={c} />], ['reason', 'Reason']]} /></Card></>}

            {dialog.is('noemail') && <Dialog title="Account activated" onClose={dialog.close}><p>The account is active, but the invitation email could not be sent. Check Settings, Email, then send the invitation again.</p><div className="form-actions"><Btn small={false} onClick={dialog.close}>Close</Btn></div></Dialog>}
            {dialog.is('work') && masters && <FormDialog wide title="Edit employment" initial={{ ...e, manager_ids: e.managers.map((m) => m.id), team_lead_ids: e.team_leads.map((m) => m.id) }} fields={[...workFields(masters, people.filter(([v]) => String(v) !== id)), { name: 'reason', label: 'Reason for the change', type: 'textarea', rows: 2 }]} onSubmit={(v) => put(clean(v))} {...common} />}
            {dialog.is('basic') && <FormDialog wide title="Edit personal details" initial={e} fields={[...basicFields, { name: 'date_of_birth', label: 'Date of birth', type: 'date' }, { name: 'gender', label: 'Gender' }, { name: 'photo_file_id', label: 'Photo', type: 'file', purpose: 'photo' }, { name: 'additional_info', label: 'Additional information', type: 'textarea' }, { name: 'reason', label: 'Reason for the change', type: 'textarea', rows: 2 }]} onSubmit={put} {...common} />}
            {dialog.is('pay') && <FormDialog wide title="Compensation" intro="This starts a new record. Earlier terms stay in the history." initial={compensationInitial(e.current_compensation)} fields={compensationFields({ hasStipend: globalHas('stipend') })} onSubmit={(v) => api.post(`${base}/compensation`, compensationBody(v))} {...common} />}
            {dialog.is('shift') && <FormDialog title="Assign shift" initial={{ start_date: today() }} fields={[{ name: 'shift_id', label: 'Shift', type: 'select', required: true, options: options(masters?.shifts) }, { name: 'is_temporary', label: 'Temporary change', type: 'checkbox' }, { name: 'start_date', label: 'From', type: 'date', required: true }, { name: 'end_date', label: 'Until', type: 'date' }]} onSubmit={(v) => api.post(`${base}/shift`, v)} {...common} />}
            {dialog.is('probation') && <FormDialog title="Confirm probation" submit="Confirm" initial={{ date: today() }} fields={[{ name: 'date', label: 'Confirmed from', type: 'date', required: true }]} onSubmit={(v) => api.post(`${base}/confirm-probation`, v)} {...common} />}
            {dialog.is('task') && <FormDialog title="Add task" fields={[{ name: 'title', label: 'Task', required: true, wide: true }]} onSubmit={(v) => api.post(`${base}/tasks`, v)} {...common} />}
            {dialog.is('policy') && <FormDialog wide title="Policy for this person" intro="Only what differs from the category is kept as a personal rule." initial={e.policy} fields={[...POLICY, { name: 'reason', label: 'Reason', type: 'textarea', rows: 2 }]} onSubmit={({ reason, ...v }) => {
              const category = masters.employment_categories.find((c) => c.id === e.category_id).policies;
              const changed = Object.entries(v).map(([k, x]) => [k, POLICY.find((f) => f.name === k)?.type === 'number' ? Number(x) : x]).filter(([k, x]) => x !== undefined && (k in category ? x !== category[k] : x !== e.policy[k] || k in (e.policy_overrides ?? {})));
              return put({ reason, policy_overrides: { ...Object.fromEntries(Object.entries(e.policy_overrides ?? {}).filter(([k]) => !POLICY.some((f) => f.name === k))), ...Object.fromEntries(changed) } });
            }} {...common} />}
            {dialog.is('document') && <NewDocument employeeId={id} onClose={dialog.close} />}
            {dialog.is('extend') && <StartExtension employee={e} onClose={dialog.close} onSaved={from.reload} />}
            {dialog.is('exit') && <StartExit employee={e} onClose={dialog.close} />}
          </Page>
        );
      }}
    </Loaded>
  );
}

export function Onboarding() {
  const from = useLoad('/hr/employees/onboarding/open');
  return (
    <Page wide title="Onboarding" hint="Everyone whose joining steps are still open" actions={<Link to="/hr/employees/new" className="btn btn-primary">Add employee</Link>}>
      <Card><Loaded from={from}>{(rows) => <Table empty="No open onboarding" rows={rows} columns={[['full_name', 'Name', (e) => <><Link to={`/hr/employees/${e.id}`} className="doc-link">{e.full_name}</Link><div className="cell-sub">{e.designation}</div></>], ['joining_date', 'Joins', (e) => day(e.joining_date)], ['login', 'Account', (e) => (!e.login_active ? 'Not invited' : e.last_login_at ? 'Signed in' : 'Invited')], ['profile', 'Profile', (e) => (e.profile_completed_at ? 'Complete' : 'Incomplete')], ['docs', 'Documents', (e) => `${e.documents_done} done, ${e.documents_open} open${e.onboarding_mode === 'manual' ? ' (no e-signature)' : ''}`], ['tasks', 'Tasks', (e) => `${e.tasks_done} of ${e.tasks}`]]} />}</Loaded></Card>
    </Page>
  );
}
