import { useState } from 'react';
import { api } from '../../api/client.js';
import { Btn, Card, Dialog, Facts, Form, FormDialog, Loaded, Page, Status, Table, Tabs, day, fileUrl, label, money, today, useAction, useDialog, useLoad, usePeople } from '../../components/kit.jsx';
import { formatDate } from '../../lib/format.js';

export function Approvals() {
  const from = useLoad('/hr/approvals');
  const [run, busy] = useAction();
  const dialog = useDialog();
  return (
    <Page title="Approvals" hint="Requests waiting for your decision">
      <Card>
        <Loaded from={from}>{(rows) => <Table empty="Nothing is waiting for you" rows={rows} columns={[['label', 'Request', (a) => <><strong>{a.label}</strong><div className="pre-wrap">{a.summary}</div>{a.history.map((h) => <div key={h.at} className="cell-sub">Approved by {h.by}{h.note && `: ${h.note}`}</div>)}</>], ['created_at', 'Asked', (a) => formatDate(a.created_at)],
          ['act', '', (a) => <><Btn tone="primary" disabled={busy} onClick={() => run(() => api.post(`/hr/approvals/${a.id}/decide`, { approve: true }), 'Approved', from.reload)}>Approve</Btn> <Btn onClick={() => dialog.open('no', a)}>Reject</Btn></>]]} />}</Loaded>
      </Card>
      {dialog.is('no') && <FormDialog title="Reject this request" submit="Reject" message="Rejected" fields={[{ name: 'note', label: 'Reason', type: 'textarea', required: true }]} onClose={dialog.close} onSaved={from.reload} onSubmit={(v) => api.post(`/hr/approvals/${dialog.item.id}/decide`, { approve: false, ...v })} />}
    </Page>
  );
}

export function ExpensesBoard({ team }) {
  const [status, setStatus] = useState('');
  const from = useLoad(`/hr/expenses?scope=${team ? 'team' : 'all'}&status=${status}`);
  const dialog = useDialog();
  return (
    <Page wide title={team ? 'Team expenses' : 'Reimbursements'} hint="Decide claims under Approvals. Approved claims are paid with the next payroll, or directly here.">
      <Card><div className="toolbar"><select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{['pending', 'approved', 'paid', 'rejected', 'cancelled'].map((s) => <option key={s} value={s}>{label(s)}</option>)}</select></div>
        <Loaded from={from}>{(rows) => <Table empty="No claims" rows={rows} columns={[['full_name', 'Name'], ...claimColumns, ['act', '', (c) => !team && c.status === 'approved' && <Btn onClick={() => dialog.open('pay', c)}>Record payment</Btn>]]} />}</Loaded></Card>
      {dialog.is('pay') && <FormDialog title={`Pay ${money(dialog.item.amount)} to ${dialog.item.full_name}`} submit="Record payment" intro="Use this when it is paid outside payroll." initial={{ paid_on: today() }} fields={[{ name: 'paid_on', label: 'Paid on', type: 'date', required: true }, { name: 'payment_reference', label: 'Reference' }]} onClose={dialog.close} onSaved={from.reload} onSubmit={(v) => api.post(`/hr/expenses/${dialog.item.id}/pay`, v)} />}
    </Page>
  );
}
export const claimColumns = [['expense_date', 'Date', (c) => day(c.expense_date)], ['category', 'Category', (c) => <>{c.category}<div className="cell-sub">{c.description}</div></>], ['amount', 'Amount', (c) => money(c.amount)], ['file', 'Receipt', (c) => (c.file_id ? <a href={fileUrl(c.file_id)} target="_blank" rel="noreferrer">{c.file_name}</a> : 'None')], ['status', 'Status', (c) => <><Status value={c.status} />{c.decision_note && <div className="cell-sub">{c.decision_note}</div>}</>]];

// --- Performance ---------------------------------------------------------------
const RATING = [[1, '1, needs improvement'], [2, '2, partly meets expectations'], [3, '3, meets expectations'], [4, '4, exceeds expectations'], [5, '5, outstanding']];
export function PerformanceView({ from, lead, dialog }) {
  const name = lead ? [['full_name', 'Name']] : [];
  return (
    <Loaded from={from}>
      {({ goals, reviews, feedback }) => (
        <>
          <Card title="Goals"><Table empty="No goals yet" rows={goals} columns={[...name, ['title', 'Goal', (g) => <>{g.kind !== 'goal' && <span className="badge badge-info">{g.kind === 'kpi' ? 'KPI' : 'Improvement plan'}</span>} {g.title}<div className="cell-sub">{g.target}</div></>], ['due_date', 'Due', (g) => day(g.due_date)], ['progress', 'Progress', (g) => `${g.progress}%`], ['status', 'Status', (g) => <Status value={g.status} />], ['act', '', (g) => g.status === 'open' && <Btn onClick={() => dialog.open('goal', g)}>Update</Btn>]]} /></Card>
          <Card title="Reviews"><Table empty="No reviews yet" rows={reviews} columns={[...name, ['period_label', 'Period', (r) => `${r.period_label} (${r.period_type})`], ['status', 'Status', (r) => <Status value={r.status} />], ['rating', 'Rating', (r) => (r.rating ? `${r.rating} of 5` : '—')], ['act', '', (r) => <Btn onClick={() => dialog.open('review', r)}>{r.status === 'completed' ? 'Read' : 'Open'}</Btn>]]} /></Card>
          <Card title="Feedback"><Table empty="No feedback yet" rows={feedback} columns={[...name, ['message', 'Feedback', (f) => <span className="pre-wrap">{f.message}</span>], ['author', 'From'], ['created_at', 'When', (f) => formatDate(f.created_at)]]} /></Card>
          {dialog.is('goal') && <FormDialog title={dialog.item.title} initial={dialog.item} fields={[{ name: 'progress', label: 'Progress (%)', type: 'number', min: 0, maxValue: 100, required: true }, ...(lead ? [{ name: 'status', label: 'Outcome', type: 'select', noBlank: true, options: [['open', 'Open'], ['achieved', 'Achieved'], ['missed', 'Missed'], ['cancelled', 'Cancelled']] }] : [])]} onClose={dialog.close} onSaved={from.reload} onSubmit={(v) => api.put(`/hr/performance/goals/${dialog.item.id}`, v)} />}
          {dialog.is('review') && <ReviewDialog review={dialog.item} lead={lead} onClose={dialog.close} onSaved={from.reload} />}
        </>
      )}
    </Loaded>
  );
}
function ReviewDialog({ review: r, lead, onClose, onSaved }) {
  const done = async () => { onClose(); await onSaved(); };
  return (
    <Dialog wide title={`${r.period_label} review${lead ? `: ${r.full_name}` : ''}`} onClose={onClose}>
      {(lead || r.status !== 'self_assessment') && <><h3>Self-assessment</h3><p className="pre-wrap">{r.self_assessment || 'Not written yet'}</p></>}
      {r.status === 'completed' ? <><Facts items={[['Rating', `${r.rating} of 5`], ['Reviewer', r.reviewer], lead && ['Recommendation', [r.recommend_promotion && 'Promotion', r.recommend_increment && 'Increment'].filter(Boolean).join(' and ')]]} /><h3>Feedback</h3><p className="pre-wrap">{r.feedback}</p></>
        : lead ? <Form submit="Complete review" onCancel={onClose} fields={[{ name: 'feedback', label: 'Feedback', type: 'textarea', required: true, rows: 6 }, { name: 'rating', label: 'Rating', type: 'select', required: true, options: RATING }, { name: 'recommend_promotion', label: 'Recommend a promotion', type: 'checkbox' }, { name: 'recommend_increment', label: 'Recommend an increment', type: 'checkbox' }]} onSubmit={async (v) => { await api.post(`/hr/performance/reviews/${r.id}/complete`, v); await done(); }} />
          : <Form submit="Submit self-assessment" onCancel={onClose} initial={r} fields={[{ name: 'self_assessment', label: 'What went well, what did not, and what you need', type: 'textarea', rows: 8, required: true }]} onSubmit={async (v) => { await api.post(`/hr/performance/reviews/${r.id}/self`, v); await done(); }} />}
      {r.status === 'completed' && <div className="form-actions"><Btn small={false} onClick={onClose}>Close</Btn></div>}
    </Dialog>
  );
}

export function PerformanceBoard({ team }) {
  const from = useLoad('/hr/performance?scope=team');
  const everyone = usePeople(!team);
  const members = useLoad(team ? '/hr/employees?pageSize=200' : null).data;
  const people = team ? (members ?? []).map((e) => [e.id, e.full_name]) : everyone;
  const dialog = useDialog();
  const who = { name: 'employee_id', label: 'Employee', type: 'select', required: true, options: people };
  const common = { onClose: dialog.close, onSaved: from.reload };
  return (
    <Page wide title={team ? 'Team performance' : 'Performance'} actions={<><Btn small={false} onClick={() => dialog.open('feedback')}>Give feedback</Btn><Btn small={false} onClick={() => dialog.open('newgoal')}>Add goal</Btn><Btn small={false} tone="primary" onClick={() => dialog.open('start')}>Start reviews</Btn></>}>
      <PerformanceView from={from} lead dialog={dialog} />
      {dialog.is('newgoal') && <FormDialog title="Add goal" fields={[who, { name: 'kind', label: 'Type', type: 'select', noBlank: true, options: [['goal', 'Goal'], ['kpi', 'KPI'], ['improvement', 'Improvement plan']] }, { name: 'title', label: 'Title', required: true, wide: true }, { name: 'target', label: 'Target' }, { name: 'due_date', label: 'Due', type: 'date' }, { name: 'description', label: 'Description', type: 'textarea' }]} onSubmit={(v) => api.post('/hr/performance/goals', v)} {...common} />}
      {dialog.is('feedback') && <FormDialog title="Give feedback" submit="Send" intro="The employee can read it." fields={[who, { name: 'message', label: 'Feedback', type: 'textarea', required: true }]} onSubmit={(v) => api.post('/hr/performance/feedback', v)} {...common} />}
      {dialog.is('start') && <FormDialog title="Start reviews" submit="Start" initial={{ employee_ids: people.map(([v]) => v) }} fields={[{ name: 'period_type', label: 'Type', type: 'select', noBlank: true, options: [['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['annual', 'Annual']] }, { name: 'period_label', label: 'Period', required: true, hint: 'e.g. Q1 2027' }, { name: 'employee_ids', label: 'Employees', type: 'checks', options: people }]} onSubmit={(v) => api.post('/hr/performance/reviews', v)} {...common} />}
    </Page>
  );
}

// --- Training -------------------------------------------------------------------
/** Questions are written as text: a question, its options, and * before the correct one. */
const questionsText = (q) => (q ?? []).map((x) => [x.question, ...x.options.map((o, i) => `${i === x.answer ? '*' : '-'} ${o}`)].join('\n')).join('\n\n');
function parseQuestions(text) {
  return String(text ?? '').split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean).map((block) => {
    const [question, ...rest] = block.split('\n').map((l) => l.trim());
    const answer = rest.findIndex((o) => o.startsWith('*'));
    if (rest.length < 2 || answer < 0 || rest.some((o) => !/^[*-]\s*\S/.test(o))) throw new Error(`Check the question "${question.slice(0, 60)}": it needs at least two options starting with "-", and "*" before the correct one.`);
    return { question, options: rest.map((o) => o.replace(/^[*-]\s*/, '')), answer };
  });
}
export function Training() {
  const from = useLoad('/hr/training');
  const people = usePeople();
  const dialog = useDialog();
  const [tab, setTab] = useState('programs');
  const item = dialog.item;
  const fields = [{ name: 'title', label: 'Title', required: true, wide: true }, { name: 'description', label: 'Description', type: 'textarea' }, { name: 'link', label: 'Link to the material', type: 'url' }, { name: 'file_id', label: 'Or a file', type: 'file', purpose: 'training' }, { name: 'questions', label: 'Assessment (optional)', type: 'textarea', rows: 8, mono: true, hint: 'A question on one line, then its options: "- option", and "* option" for the correct one. Leave an empty line between questions.' }, { name: 'pass_percent', label: 'Pass mark (%)', type: 'number', min: 1, maxValue: 100 }, { name: 'certificate_months', label: 'Certificate valid for (months)', type: 'number', min: 1, hint: 'Empty: does not expire' }];
  const save = (v) => { const body = { ...v, questions: parseQuestions(v.questions), pass_percent: v.pass_percent || 60, certificate_months: v.certificate_months || null, is_archived: Boolean(item?.is_archived) }; return item ? api.put(`/hr/training/${item.id}`, body) : api.post('/hr/training', body); };
  const [run, busy] = useAction();
  return (
    <Page wide title="Training" actions={<Btn small={false} tone="primary" onClick={() => dialog.open('edit', null)}>Add program</Btn>}>
      <Tabs value={tab} onChange={setTab} tabs={[['programs', 'Programs'], ['people', 'Assigned people']]} />
      <Loaded from={from}>
        {({ programs, assignments }) => <Card>{tab === 'programs'
          ? <Table empty="No programs yet" rows={programs} columns={[['title', 'Program', (p) => <><strong>{p.title}</strong>{p.is_archived ? <span className="badge badge-muted">Archived</span> : null}<div className="cell-sub">{p.description}</div></>], ['questions', 'Questions', (p) => p.questions.length], ['done', 'Completed', (p) => { const a = assignments.filter((x) => x.program_id === p.id); return `${a.filter((x) => x.status === 'completed').length} of ${a.length}`; }], ['act', '', (p) => <>{!p.is_archived && <Btn onClick={() => dialog.open('assign', p)}>Assign</Btn>} <Btn onClick={() => dialog.open('edit', p)}>Edit</Btn> <Btn disabled={busy} onClick={() => run(() => api.put(`/hr/training/${p.id}`, { ...p, is_archived: !p.is_archived }), null, from.reload)}>{p.is_archived ? 'Restore' : 'Archive'}</Btn></>]]} />
          : <Table empty="Nobody is assigned" rows={assignments} columns={[['full_name', 'Name'], ['title', 'Program'], ['due_date', 'Due', (a) => day(a.due_date)], ['status', 'Status', (a) => <Status value={a.status} />], ['score', 'Score', (a) => (a.score === null ? '—' : `${a.score}%`)], ['certificate_expires_on', 'Certificate until', (a) => day(a.certificate_expires_on)], ['feedback', 'Feedback']]} />}</Card>}
      </Loaded>
      {dialog.is('edit') && <FormDialog wide title={item ? 'Edit program' : 'Add program'} fields={fields} initial={item ? { ...item, questions: questionsText(item.questions) } : { pass_percent: 60 }} onClose={dialog.close} onSaved={from.reload} onSubmit={save} />}
      {dialog.is('assign') && <FormDialog title={`Assign ${item.title}`} submit="Assign" message="Assigned" fields={[{ name: 'employee_ids', label: 'Employees', type: 'checks', options: people }, { name: 'due_date', label: 'Due', type: 'date' }]} initial={{ employee_ids: [] }} onClose={dialog.close} onSaved={from.reload} onSubmit={(v) => api.post(`/hr/training/${item.id}/assign`, v)} />}
    </Page>
  );
}

// --- Assets -----------------------------------------------------------------------
const CONDITIONS = ['New', 'Good', 'Fair', 'Damaged'];
export function Assets() {
  const from = useLoad('/hr/assets');
  const people = usePeople();
  const dialog = useDialog();
  const item = dialog.item;
  const common = { onClose: dialog.close, onSaved: from.reload };
  return (
    <Page wide title="Assets" hint="For a signed receipt, create an Asset Agreement from the employee's page after assigning." actions={<Btn small={false} tone="primary" onClick={() => dialog.open('edit', null)}>Add asset</Btn>}>
      <Card><Loaded from={from}>{(rows) => <Table empty="No assets yet" rows={rows} columns={[['asset_tag', 'Tag'], ['name', 'Asset', (a) => <>{a.name}<div className="cell-sub">{a.category}{a.serial_number && `, ${a.serial_number}`}</div></>], ['item_condition', 'Condition'], ['holder', 'Held by', (a) => (a.employee_name ? <>{a.employee_name}<div className="cell-sub">since {day(a.assigned_on)}{a.acknowledged_at ? ', confirmed' : ', not confirmed'}</div></> : '—')], ['status', 'Status', (a) => <Status value={a.status} />],
        ['act', '', (a) => <>{a.status === 'available' && <Btn tone="primary" onClick={() => dialog.open('assign', a)}>Assign</Btn>} {a.status === 'assigned' && <Btn onClick={() => dialog.open('return', a)}>Return</Btn>} <Btn onClick={() => dialog.open('maintain', a)}>Maintenance</Btn> <Btn onClick={() => dialog.open('history', a)}>History</Btn> <Btn onClick={() => dialog.open('edit', a)}>Edit</Btn></>]]} />}</Loaded></Card>
      {dialog.is('edit') && <FormDialog title={item ? 'Edit asset' : 'Add asset'} initial={item ?? { item_condition: 'New' }} fields={[{ name: 'asset_tag', label: 'Tag', required: true }, { name: 'name', label: 'Name', required: true }, { name: 'category', label: 'Category', required: true, suggest: ['Laptop', 'Monitor', 'Phone', 'Access card', 'Software licence', 'Accessory'] }, { name: 'serial_number', label: 'Serial number' }, { name: 'purchase_date', label: 'Bought', type: 'date' }, { name: 'warranty_until', label: 'Warranty until', type: 'date' }, { name: 'item_condition', label: 'Condition', type: 'select', noBlank: true, options: CONDITIONS.map((c) => [c, c]) }, ...(item && item.status !== 'assigned' ? [{ name: 'status', label: 'Status', type: 'select', noBlank: true, options: [['available', 'Available'], ['maintenance', 'In maintenance'], ['retired', 'Retired']] }] : []), { name: 'notes', label: 'Notes', type: 'textarea' }]} onSubmit={(v) => (item ? api.put(`/hr/assets/${item.id}`, v) : api.post('/hr/assets', v))} {...common} />}
      {dialog.is('assign') && <FormDialog title={`Assign ${item.name}`} submit="Assign" initial={{ assigned_on: today() }} fields={[{ name: 'employee_id', label: 'Employee', type: 'select', required: true, options: people }, { name: 'assigned_on', label: 'From', type: 'date', required: true }, { name: 'notes', label: 'Notes', type: 'textarea' }]} onSubmit={(v) => api.post(`/hr/assets/${item.id}/assign`, v)} {...common} />}
      {dialog.is('return') && <FormDialog title={`Return of ${item.name}`} submit="Record return" initial={{ returned_on: today(), condition_in: item.item_condition }} fields={[{ name: 'returned_on', label: 'Returned on', type: 'date', required: true }, { name: 'condition_in', label: 'Condition', type: 'select', noBlank: true, options: CONDITIONS.map((c) => [c, c]) }, { name: 'needs_maintenance', label: 'Needs maintenance', type: 'checkbox' }, { name: 'notes', label: 'Notes', type: 'textarea' }]} onSubmit={(v) => api.post(`/hr/assets/${item.id}/return`, v)} {...common} />}
      {dialog.is('maintain') && <FormDialog title={`Maintenance of ${item.name}`} initial={{ performed_on: today() }} fields={[{ name: 'performed_on', label: 'Date', type: 'date', required: true }, { name: 'cost', label: 'Cost (₹)', type: 'number', min: 0, step: 0.01 }, { name: 'description', label: 'What was done', type: 'textarea', required: true }]} onSubmit={(v) => api.post(`/hr/assets/${item.id}/maintenance`, v)} {...common} />}
      {dialog.is('history') && <AssetHistory asset={item} onClose={dialog.close} />}
    </Page>
  );
}
function AssetHistory({ asset, onClose }) {
  const from = useLoad(`/hr/assets/${asset.id}`);
  return <Dialog wide title={`${asset.name} (${asset.asset_tag})`} onClose={onClose}><Loaded from={from}>{(a) => <><h3>Holders</h3><Table empty="Never assigned" rows={a.history} columns={[['full_name', 'Name'], ['assigned_on', 'From', (x) => day(x.assigned_on)], ['returned_on', 'Returned', (x) => day(x.returned_on)], ['condition', 'Condition out / in', (x) => `${x.condition_out} / ${x.condition_in ?? '—'}`], ['notes', 'Notes']]} /><h3>Maintenance</h3><Table empty="None" rows={a.maintenance} columns={[['performed_on', 'Date', (x) => day(x.performed_on)], ['description', 'What'], ['cost', 'Cost', (x) => money(x.cost)]]} /></>}</Loaded><div className="form-actions"><Btn small={false} onClick={onClose}>Close</Btn></div></Dialog>;
}

export function Announcements() {
  const from = useLoad('/hr/announcements');
  const dialog = useDialog();
  return (
    <Page title="Announcements" actions={<Btn small={false} tone="primary" onClick={() => dialog.open('new')}>New announcement</Btn>}>
      <Loaded from={from}>{(rows) => <Card><Table empty="No announcements yet" rows={rows} columns={[['title', 'Announcement', (a) => <><strong>{a.title}</strong><div className="pre-wrap">{a.message}</div></>], ['author', 'By'], ['created_at', 'When', (a) => formatDate(a.created_at)]]} /></Card>}</Loaded>
      {dialog.is('new') && <FormDialog title="New announcement" submit="Publish" message="Published" intro="Everyone who currently works here is notified in the app." fields={[{ name: 'title', label: 'Title', required: true, wide: true }, { name: 'message', label: 'Message', type: 'textarea', required: true, rows: 6 }, { name: 'send_email', label: 'Also send it by email', type: 'checkbox' }]} onClose={dialog.close} onSaved={from.reload} onSubmit={(v) => api.post('/hr/announcements', v)} />}
    </Page>
  );
}
