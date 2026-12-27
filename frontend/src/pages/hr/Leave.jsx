import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client.js';
import { Btn, Card, FormDialog, Loaded, Page, Status, Table, day, options, thisMonth, useAction, useDialog, useLoad, useMasters, usePeople } from '../../components/kit.jsx';

export const leaveFields = (types) => [
  { name: 'leave_type_id', label: 'Leave type', type: 'select', required: true, options: options(types) }, { name: 'is_half_day', label: 'Half day', type: 'checkbox' },
  { name: 'start_date', label: 'From', type: 'date', required: true, changes: (v, s) => (!s.end_date || s.end_date < v || s.is_half_day ? { end_date: v } : {}) }, { name: 'end_date', label: 'To', type: 'date', required: true }, { name: 'reason', label: 'Reason', type: 'textarea' },
];

/** Balances and requests of one person; used by HR, managers and the person. */
export function LeaveRecord({ employeeId, hr, own }) {
  const year = new Date().getFullYear();
  const [y, setY] = useState(year);
  const from = useLoad(`/hr/leave?year=${y}${employeeId ? `&employee_id=${employeeId}` : ''}`);
  const masters = useMasters();
  const dialog = useDialog();
  const [run, busy] = useAction();
  return (
    <Loaded from={from}>
      {({ balances, requests }) => (
        <>
          <Card title="Balances" actions={<><select aria-label="Year" value={y} onChange={(e) => setY(e.target.value)}>{[year - 1, year, year + 1].map((n) => <option key={n}>{n}</option>)}</select>{(own || hr) && <Btn tone="primary" onClick={() => dialog.open('apply')}>{own ? 'Request leave' : 'Enter leave'}</Btn>}</>}>
            <Table rowKey={(b) => b.leave_type_id} rows={balances} columns={[['name', 'Type', (b) => <>{b.name}{!b.is_paid && <span className="cell-sub"> unpaid</span>}</>], ['earned', 'Earned', (b) => b.earned ?? 'As approved'], ['used', 'Used'], ['pending', 'Pending'], ['available', 'Available', (b) => b.available ?? '—'], hr && ['act', '', (b) => <Btn onClick={() => dialog.open('balance', b)}>Adjust</Btn>]].filter(Boolean)} />
          </Card>
          <Card title="Requests">
            <Table empty="No leave this year" rows={requests} columns={[['leave_type', 'Type'], ['start_date', 'From', (r) => day(r.start_date)], ['end_date', 'To', (r) => day(r.end_date)], ['days', 'Days'], ['reason', 'Reason'], ['status', 'Status', (r) => <><Status value={r.status} />{r.decision_note && <div className="cell-sub">{r.decision_note}</div>}</>],
              ['act', '', (r) => (own || hr) && ['pending', 'approved'].includes(r.status) && <Btn disabled={busy} onClick={() => run(() => api.post(`/hr/leave/${r.id}/cancel`, {}), 'Leave cancelled', from.reload)}>Cancel leave</Btn>]]} />
          </Card>
          {dialog.is('apply') && <FormDialog title={own ? 'Request leave' : 'Enter leave'} submit="Submit" message="Leave submitted" fields={leaveFields(masters?.leave_types)} onClose={dialog.close} onSaved={from.reload} onSubmit={(v) => api.post('/hr/leave', { ...v, employee_id: own ? undefined : employeeId })} />}
          {dialog.is('balance') && <FormDialog title={`Adjust ${dialog.item.name}, ${y}`} intro="These values replace any earlier adjustment for the year." initial={{ adjustment: 0 }} fields={[{ name: 'adjustment', label: 'Days to add (minus to remove)', type: 'number', step: 0.5, required: true }, { name: 'quota_override', label: 'Yearly quota for this person', type: 'number', step: 0.5, min: 0, hint: 'Empty uses the policy' }, { name: 'reason', label: 'Reason', type: 'textarea' }]} onClose={dialog.close} onSaved={from.reload} onSubmit={(v) => api.put('/hr/leave/balance', { ...v, employee_id: employeeId, leave_type_id: dialog.item.leave_type_id, year: y })} />}
        </>
      )}
    </Loaded>
  );
}

export function LeaveBoard({ team }) {
  const [month, setMonth] = useState(thisMonth());
  const [person, setPerson] = useState('');
  const people = usePeople(!team);
  const last = new Date(Number(month.slice(0, 4)), Number(month.slice(5)), 0).getDate();
  const from = useLoad(`/hr/leave/calendar?from=${month}-01&to=${month}-${last}`);
  return (
    <Page wide title={team ? 'Team leave' : 'Leave'} actions={<Link to="/approvals" className="btn btn-ghost">Requests to approve</Link>}>
      <Card title="Who is away" actions={<input type="month" aria-label="Month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />}>
        <Loaded from={from}>{(rows) => <Table empty="Nobody is away this month" rows={rows} columns={[['full_name', 'Name'], ['department', 'Department'], ['leave_type', 'Type'], ['start_date', 'From', (r) => day(r.start_date)], ['end_date', 'To', (r) => day(r.end_date)], ['days', 'Days'], ['status', 'Status', (r) => <Status value={r.status} />]]} />}</Loaded>
      </Card>
      {!team && <><div className="toolbar"><select aria-label="Employee" value={person} onChange={(e) => setPerson(e.target.value)}><option value="">Open a person's balances and requests…</option>{people.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></div>{person && <LeaveRecord key={person} employeeId={person} hr />}</>}
    </Page>
  );
}
