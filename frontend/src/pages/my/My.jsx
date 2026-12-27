import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api/client.js';
import { Btn, Card, Dialog, Facts, Form, FormDialog, Loaded, Page, Stats, Status, Table, day, fileUrl, label, money, thisMonth, time, today, useAction, useDialog, useLoad } from '../../components/kit.jsx';
import { Alert } from '../../components/ui.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { formatDate, timeAgo } from '../../lib/format.js';
import { DAY_STATUSES, MonthGrid } from '../hr/Attendance.jsx';
import { CompensationTable } from '../hr/Employees.jsx';
import { LeaveRecord } from '../hr/Leave.jsx';
import { PayLines } from '../hr/Payroll.jsx';
import { PerformanceView, claimColumns } from '../hr/Talent.jsx';

function CheckIn({ record, onDone }) {
  const { ownHas } = useAuth();
  const [run, busy] = useAction();
  const go = (action) => run(() => api.post(`/hr/attendance/me/${action}`), action === 'check-in' ? 'Checked in' : 'Checked out', onDone);
  return (
    <Card title="Today" actions={ownHas('attendance_login') && (!record?.check_in ? <Btn tone="primary" small={false} disabled={busy} onClick={() => go('check-in')}>Check in</Btn> : <Btn small={false} disabled={busy} onClick={() => go('check-out')}>{record.check_out ? 'Check out again' : 'Check out'}</Btn>)}>
      <Facts items={[['Status', <Status key="s" value={record?.status ?? 'unmarked'} />], record?.check_in && ['Checked in', time(record.check_in)], record?.check_out && ['Checked out', time(record.check_out)]]} />
      {!ownHas('attendance_login') && <p className="hint">Your manager marks attendance.</p>}
    </Card>
  );
}

export function MyDashboard() {
  const { user } = useAuth();
  const from = useLoad('/hr/dashboard/me');
  const news = useLoad('/hr/announcements').data ?? [];
  return (
    <Page title={`Hello, ${user.name.split(' ')[0]}`}>
      <Loaded from={from}>
        {(d) => (
          <>
            {d.joining_date > today() && <Alert tone="info" title={`You join on ${day(d.joining_date)}`}>Until then, complete your profile and sign any documents sent to you.</Alert>}
            {d.missing_profile.length > 0 && <Alert tone="info" title="Complete your profile" action={<Link to="/my/profile">Open profile</Link>}>Still needed: {d.missing_profile.join(', ')}.</Alert>}
            {d.to_sign.length > 0 && <Alert tone="warning" title="Documents to sign" action={<Link to="/my-documents">Open my documents</Link>}>{d.to_sign.map((g) => g.title).join(', ')}</Alert>}
            <Stats items={[d.timesheets && ['Timesheets missing', d.timesheets.missing, d.timesheets.missing ? 'bad' : ''], d.timesheets && ['Timesheets due', d.timesheets.due], d.goals !== null && ['Open goals', d.goals], d.training !== null && ['Training to do', d.training], ...(d.leave ?? []).filter((b) => b.earned > 0).map((b) => [`${b.name} left`, b.available])]} />
            <div className="columns">
              {d.joining_date <= today() && <CheckIn record={d.attendance} onDone={from.reload} />}
              <Card title="Announcements">{news.length ? <ul className="plain-list">{news.slice(0, 5).map((a) => <li key={a.id}><div><strong>{a.title}</strong><div className="pre-wrap">{a.message}</div><span className="muted small">{timeAgo(a.created_at)}</span></div></li>)}</ul> : <p className="muted">No announcements</p>}</Card>
            </div>
          </>
        )}
      </Loaded>
    </Page>
  );
}

export function MyAttendance() {
  const [month, setMonth] = useState(thisMonth());
  const from = useLoad(`/hr/attendance/me?month=${month}`);
  const dialog = useDialog();
  return (
    <Page title="Attendance" wide actions={<Btn small={false} onClick={() => dialog.open('fix')}>Ask for a correction</Btn>}>
      <div className="toolbar"><input type="month" aria-label="Month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} /></div>
      <Loaded from={from}>
        {(v) => (
          <>
            <CheckIn record={v.today} onDone={from.reload} />
            <Stats items={Object.entries(v.employees[0].totals).map(([k, n]) => [k === 'unmarked' ? 'Not marked' : DAY_STATUSES.find(([s]) => s === k)?.[1] ?? label(k), n])} />
            <Card title="Month"><MonthGrid view={v} /></Card>
            <Card title="Correction requests"><Table empty="None" rows={v.corrections} columns={[['work_date', 'Date', (c) => day(c.work_date)], ['requested_status', 'Asked for', (c) => <Status value={c.requested_status} />], ['reason', 'Reason'], ['status', 'Status', (c) => <><Status value={c.status} />{c.decision_note && <div className="cell-sub">{c.decision_note}</div>}</>]]} /></Card>
          </>
        )}
      </Loaded>
      {dialog.is('fix') && <FormDialog title="Ask for a correction" submit="Send" message="Request sent" fields={[{ name: 'work_date', label: 'Date', type: 'date', required: true, maxValue: today() }, { name: 'requested_status', label: 'It should be', type: 'select', required: true, options: DAY_STATUSES.filter(([k]) => ['present', 'half_day', 'wfh', 'comp_off'].includes(k)) }, { name: 'reason', label: 'Reason', type: 'textarea', required: true }]} onClose={dialog.close} onSaved={from.reload} onSubmit={(v) => api.post('/hr/attendance/me-corrections', v)} />}
    </Page>
  );
}

export const MyLeave = () => <Page title="Leave"><LeaveRecord own /></Page>;

export function MyCompensation() {
  const from = useLoad('/hr/employees/me');
  return <Page wide title="Compensation" hint="Only you, HR and administrators can see this."><Loaded from={from}>{(e) => <Card title="History"><CompensationTable rows={e.compensation} /></Card>}</Loaded></Page>;
}

export function MyPayslips() {
  const from = useLoad('/hr/payroll/me');
  const dialog = useDialog();
  return (
    <Page title="Payslips">
      <Card><Loaded from={from}>{(rows) => <Table empty="No payslips yet" rows={rows} columns={[['month', 'Month'], ['gross', 'Gross', (r) => money(r.gross)], ['deductions', 'Deductions', (r) => money(r.deductions)], ['net', 'Net', (r) => <strong>{money(r.net)}</strong>], ['paid_on', 'Paid', (r) => day(r.paid_on)], ['act', '', (r) => <><Btn onClick={() => dialog.open('lines', r)}>Details</Btn> <a className="btn btn-ghost btn-sm" href={`/api/hr/payroll/me/${r.id}/payslip`}>Download</a></>]]} />}</Loaded></Card>
      {dialog.is('lines') && <Dialog wide title={`Pay for ${dialog.item.month}`} onClose={dialog.close}><PayLines entry={dialog.item} /><div className="form-actions"><Btn small={false} onClick={dialog.close}>Close</Btn></div></Dialog>}
    </Page>
  );
}

export function MyExpenses() {
  const from = useLoad('/hr/expenses');
  const dialog = useDialog();
  const [run, busy] = useAction();
  return (
    <Page title="Reimbursements" actions={<Btn small={false} tone="primary" onClick={() => dialog.open('new')}>New claim</Btn>}>
      <Card><Loaded from={from}>{(rows) => <Table empty="No claims yet" rows={rows} columns={[...claimColumns, ['act', '', (c) => c.status === 'pending' && <Btn disabled={busy} onClick={() => run(() => api.post(`/hr/expenses/${c.id}/cancel`), 'Claim cancelled', from.reload)}>Cancel claim</Btn>]]} />}</Loaded></Card>
      {dialog.is('new') && <FormDialog title="New claim" submit="Submit" message="Claim submitted" initial={{ expense_date: today() }} fields={[{ name: 'category', label: 'Category', type: 'select', required: true, options: (from.body?.categories ?? []).map((c) => [c, c]) }, { name: 'expense_date', label: 'Date', type: 'date', required: true, maxValue: today() }, { name: 'amount', label: 'Amount (₹)', type: 'number', min: 0.01, step: 0.01, required: true }, { name: 'file_id', label: 'Receipt', type: 'file', purpose: 'receipt' }, { name: 'description', label: 'What was it for', type: 'textarea', required: true }]} onClose={dialog.close} onSaved={from.reload} onSubmit={(v) => api.post('/hr/expenses', v)} />}
    </Page>
  );
}

export function MyPerformance() {
  const from = useLoad('/hr/performance');
  const dialog = useDialog();
  return <Page title="Performance"><PerformanceView from={from} dialog={dialog} /></Page>;
}

export function MyTraining() {
  const from = useLoad('/hr/training/mine');
  const dialog = useDialog();
  return (
    <Page title="Training">
      <Card><Loaded from={from}>{(rows) => <Table empty="No training assigned" rows={rows} columns={[['title', 'Training', (t) => <><strong>{t.title}</strong><div className="cell-sub">{t.description}</div></>], ['material', 'Material', (t) => <>{t.link && <a href={t.link} target="_blank" rel="noreferrer">Open link</a>} {t.file_id && <a href={fileUrl(t.file_id)} target="_blank" rel="noreferrer">Open file</a>}</>], ['due_date', 'Due', (t) => day(t.due_date)], ['status', 'Status', (t) => <><Status value={t.status} />{t.score !== null && <div className="cell-sub">Score {t.score}%</div>}{t.certificate_expires_on && <div className="cell-sub">Valid until {day(t.certificate_expires_on)}</div>}</>], ['act', '', (t) => t.status !== 'completed' && <Btn tone="primary" onClick={() => dialog.open('do', t)}>{t.questions.length ? 'Take assessment' : 'Mark as completed'}</Btn>]]} />}</Loaded></Card>
      {dialog.is('do') && <Assessment item={dialog.item} onClose={dialog.close} onDone={from.reload} />}
    </Page>
  );
}
function Assessment({ item, onClose, onDone }) {
  const [result, setResult] = useState(null);
  return (
    <Dialog wide title={item.title} onClose={onClose}>
      {result ? <><Alert tone={result.passed ? 'success' : 'warning'} title={result.passed ? 'Completed' : 'Not passed yet'}>{result.score !== null && `You scored ${result.score}%. The pass mark is ${result.pass_percent}%.`}{!result.passed && ' Review the material and try again.'}</Alert><div className="form-actions"><Btn small={false} onClick={onClose}>Close</Btn></div></>
        : <Form submit="Submit" onCancel={onClose} fields={[...item.questions.map((q, i) => ({ name: `q${i}`, label: `${i + 1}. ${q.question}`, type: 'select', required: true, wide: true, options: q.options.map((o, n) => [n, o]) })), { name: 'feedback', label: 'Feedback on this training (optional)', type: 'textarea', rows: 2 }]} onSubmit={async (v) => { const { data } = await api.post(`/hr/training/mine/${item.id}/complete`, { answers: item.questions.map((_, i) => Number(v[`q${i}`])), feedback: v.feedback }); setResult(data); await onDone(); }} />}
    </Dialog>
  );
}

export function MyAssets() {
  const from = useLoad('/hr/assets/mine');
  const [run, busy] = useAction();
  return <Page title="Assets"><Card><Loaded from={from}>{(rows) => <Table empty="No assets assigned to you" rows={rows} columns={[['name', 'Asset', (a) => <>{a.name}<div className="cell-sub">{a.asset_tag}{a.serial_number && `, ${a.serial_number}`}</div></>], ['condition_out', 'Condition'], ['assigned_on', 'From', (a) => day(a.assigned_on)], ['returned_on', 'Returned', (a) => day(a.returned_on)], ['act', '', (a) => !a.returned_on && (a.acknowledged_at ? <span className="muted small">Confirmed {day(a.acknowledged_at)}</span> : <Btn tone="primary" disabled={busy} onClick={() => run(() => api.post(`/hr/assets/mine/${a.id}/acknowledge`), 'Confirmed', from.reload)}>Confirm receipt</Btn>)]]} />}</Loaded></Card></Page>;
}

export function MyResignation() {
  const from = useLoad('/hr/exits/mine');
  const [again, setAgain] = useState(false);
  if (from.error) return <Loaded from={from} />;
  const r = from.data;
  const open = r && ['requested', 'in_progress', 'completed'].includes(r.status);
  return (
    <Page title="Resignation">
      {r && <Card title="Your request"><Facts items={[['Sent', formatDate(r.created_at)], ['Last working date', day(r.last_working_date)], ['Status', { requested: 'Waiting for HR', in_progress: 'Accepted', completed: 'Completed', rejected: 'Not accepted', cancelled: 'Cancelled' }[r.status]]]} /></Card>}
      {from.body && !open && (again ? <Card title="Resign"><Form submit="Send resignation" onCancel={() => setAgain(false)} fields={[{ name: 'last_working_date', label: 'Proposed last working date', type: 'date', required: true, min: today() }, { name: 'remarks', label: 'Reason', type: 'textarea', required: true }]} onSubmit={async (v) => { await api.post('/hr/exits/resign', v); setAgain(false); await from.reload(); }} /></Card> : <Card><p>Your request goes to HR, who confirm the last working date with you.</p><div className="form-actions"><Btn small={false} onClick={() => setAgain(true)}>Write a resignation</Btn></div></Card>)}
    </Page>
  );
}

export function Notifications() {
  const from = useLoad('/notifications?limit=100');
  const navigate = useNavigate();
  const [run] = useAction();
  const open = (n) => run(async () => { if (!n.is_read) await api.post(`/notifications/${n.id}/read`); if (n.link) navigate(n.link); else if (n.type === 'signature_requested') navigate('/my-documents'); else if (n.document_id) navigate(`/documents/${n.document_id}`); else await from.reload(); });
  return (
    <Page title="Notifications" actions={<Btn small={false} onClick={() => run(() => api.post('/notifications/read-all'), null, from.reload)}>Mark all as read</Btn>}>
      <Card><Loaded from={from}>{(rows) => <Table empty="You're all caught up" rows={rows} columns={[['title', 'Notification', (n) => <><button type="button" className="link-btn" onClick={() => open(n)}>{n.is_read ? n.title : <strong>{n.title}</strong>}</button><div className="cell-sub pre-wrap">{n.message}</div></>], ['created_at', 'When', (n) => timeAgo(n.created_at)]]} />}</Loaded></Card>
    </Page>
  );
}

export function Helpdesk() {
  const { isHr, user } = useAuth();
  const from = useLoad('/hr/helpdesk');
  const dialog = useDialog();
  return (
    <Page title="HR helpdesk" actions={user.employee && <Btn small={false} tone="primary" onClick={() => dialog.open('new')}>Ask HR</Btn>}>
      <Card><Loaded from={from}>{(rows) => <Table empty="No questions yet" rows={rows} columns={[['subject', 'Subject', (t) => <><button type="button" className="link-btn" onClick={() => dialog.open('ticket', t)}>{t.subject}</button>{isHr && <div className="cell-sub">{t.employee_name}</div>}</>], ['messages', 'Messages', (t) => t.messages.length], ['updated_at', 'Updated', (t) => timeAgo(t.updated_at)], ['status', 'Status', (t) => <Status value={t.status} />]]} />}</Loaded></Card>
      {dialog.is('new') && <FormDialog title="Ask HR" submit="Send" message="Sent to HR" fields={[{ name: 'subject', label: 'Subject', required: true, wide: true }, { name: 'message', label: 'Message', type: 'textarea', required: true }]} onClose={dialog.close} onSaved={from.reload} onSubmit={(v) => api.post('/hr/helpdesk', v)} />}
      {dialog.is('ticket') && <Dialog wide title={dialog.item.subject} onClose={dialog.close}>
        <ul className="plain-list">{dialog.item.messages.map((m) => <li key={m.id}><div><strong>{m.author}</strong> <span className="muted small">{formatDate(m.created_at)}</span><div className="pre-wrap">{m.message}</div></div></li>)}</ul>
        <Form submit="Reply" onCancel={dialog.close} fields={[{ name: 'message', label: 'Reply', type: 'textarea', required: true }, { name: 'resolve', label: 'Mark as resolved', type: 'checkbox' }]} onSubmit={async (v) => { await api.post('/hr/helpdesk', { ...v, ticket_id: dialog.item.id }); dialog.close(); await from.reload(); }} />
      </Dialog>}
    </Page>
  );
}
