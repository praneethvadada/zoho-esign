import { useEffect, useState } from 'react';
import { api } from '../../api/client.js';
import { Btn, Card, FormDialog, Loaded, Page, Stats, Status, Table, Tabs, day, label, options, thisMonth, time, today, useAction, useDialog, useLoad, useMasters, usePeople } from '../../components/kit.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { attendanceStats } from './Home.jsx';

export const DAY_STATUSES = [['present', 'Present'], ['absent', 'Absent'], ['half_day', 'Half day'], ['leave', 'Leave'], ['wfh', 'Work from home'], ['holiday', 'Holiday'], ['weekly_off', 'Weekly off'], ['comp_off', 'Comp off']];
const SHORT = { present: 'P', absent: 'A', half_day: 'H', leave: 'L', wfh: 'W', holiday: 'HO', weekly_off: 'O', comp_off: 'CO', unmarked: '?' };

export function MonthGrid({ view }) {
  return (
    <>
      <div className="table-wrap">
        <table className="month-grid">
          <thead><tr><th>Name</th>{view.days.map((d) => <th key={d}>{Number(d.slice(8))}</th>)}</tr></thead>
          <tbody>{view.employees.map((e) => <tr key={e.id}><td>{e.full_name}</td>{view.days.map((d) => { const s = e.days[d]?.status; return <td key={d} className={s ? `day-${s}` : ''} title={s ? `${day(d)}: ${label(s)}${e.days[d].leave ? ` (${e.days[d].leave})` : ''}${e.days[d].remarks ? `. ${e.days[d].remarks}` : ''}` : undefined}>{SHORT[s] ?? ''}</td>; })}</tr>)}</tbody>
        </table>
      </div>
      <p className="hint">P present, W work from home, H half day, L leave, A absent, CO comp off, HO holiday, O weekly off, ? not marked</p>
    </>
  );
}

function Filters({ value, onChange }) {
  const masters = useMasters();
  const people = usePeople();
  const pick = (key, name, list) => <select aria-label={name} value={value[key] ?? ''} onChange={(e) => onChange({ ...value, [key]: e.target.value })}><option value="">{name}</option>{list.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>;
  return <>{pick('department_id', 'All departments', options(masters?.departments))}{pick('supervisor_id', 'All managers', people)}</>;
}
export const queryOf = (o) => Object.entries(o).filter(([, v]) => v).map(([k, v]) => `&${k}=${v}`).join('');
export { Filters };

function Daily({ team, filters }) {
  const { globalHas } = useAuth();
  const [date, setDate] = useState(today());
  const from = useLoad(`/hr/attendance/day?date=${date}${queryOf(filters)}`);
  const [draft, setDraft] = useState({});
  const [picked, setPicked] = useState([]);
  const [run, busy] = useAction();
  const dialog = useDialog();
  useEffect(() => { setDraft({}); setPicked([]); }, [from.data]);
  const canMark = (!team || globalHas('manager_attendance')) && !(team && from.data?.locked);
  const setMany = (status) => setDraft((d) => ({ ...d, ...Object.fromEntries(picked.map((id) => [id, { ...d[id], status }])) }));
  async function save(reason) {
    const people = from.data.people;
    const entries = Object.entries(draft).map(([id, v]) => { const p = people.find((x) => x.id === Number(id)); return { employee_id: Number(id), status: v.status ?? p.status, remarks: v.remarks ?? p.remarks ?? '' }; }).filter((e) => e.status);
    return api.post('/hr/attendance/mark', { date, entries, reason });
  }
  return (
    <Card>
      <div className="toolbar">
        <input type="date" aria-label="Date" value={date} max={today()} onChange={(e) => e.target.value && setDate(e.target.value)} />
        {canMark && <>
          <select aria-label="Mark selected as" value="" disabled={!picked.length} onChange={(e) => setMany(e.target.value)}><option value="">Mark {picked.length || ''} selected as…</option>{DAY_STATUSES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
          <button type="button" className="btn btn-primary" disabled={busy || !Object.keys(draft).length} onClick={() => (from.data.locked ? dialog.open('reason') : run(() => save(), 'Attendance saved', from.reload))}>Save attendance</button>
        </>}
        {from.data?.locked && <span className="badge badge-warning">Month locked</span>}
      </div>
      <Loaded from={from}>
        {({ people, stats }) => (
          <div className="stack">
            <Stats items={attendanceStats(stats)} />
            <Table empty="Nobody to show for this day" rows={people} columns={[
              canMark && ['pick', <input key="all" type="checkbox" aria-label="Select everyone" checked={people.length > 0 && picked.length === people.length} onChange={(e) => setPicked(e.target.checked ? people.map((p) => p.id) : [])} />, (p) => <input type="checkbox" aria-label={`Select ${p.full_name}`} checked={picked.includes(p.id)} onChange={(e) => setPicked((x) => (e.target.checked ? [...x, p.id] : x.filter((i) => i !== p.id)))} />],
              ['full_name', 'Name', (p) => <><strong>{p.full_name}</strong><div className="cell-sub">{p.employee_code}{p.day_type !== 'working' && `, ${label(p.day_type).toLowerCase()}`}</div></>],
              ['department', 'Department'],
              ['times', 'Check in / out', (p) => (p.check_in ? `${time(p.check_in)} / ${time(p.check_out)}` : '—')],
              ['status', 'Status', (p) => (canMark ? <select aria-label={`Status of ${p.full_name}`} value={draft[p.id]?.status ?? p.status ?? ''} onChange={(e) => setDraft((d) => ({ ...d, [p.id]: { ...d[p.id], status: e.target.value } }))}><option value="" disabled>{p.check_in ? 'Checked in, confirm' : 'Not marked'}</option>{DAY_STATUSES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select> : <Status value={p.status ?? 'unmarked'} />)],
              ['remarks', 'Remarks', (p) => (canMark ? <input aria-label={`Remarks for ${p.full_name}`} maxLength={500} value={draft[p.id]?.remarks ?? p.remarks ?? ''} onChange={(e) => setDraft((d) => ({ ...d, [p.id]: { ...d[p.id], remarks: e.target.value } }))} /> : p.remarks || '—')],
              ['marked_by', 'Marked by'],
            ].filter(Boolean)} />
          </div>
        )}
      </Loaded>
      {dialog.is('reason') && <FormDialog title="This month is locked" intro="Say why the locked attendance is being corrected. The reason goes in the audit log." submit="Save correction" fields={[{ name: 'reason', label: 'Reason', type: 'textarea', required: true }]} onClose={dialog.close} onSaved={from.reload} onSubmit={(v) => save(v.reason)} />}
    </Card>
  );
}

function Monthly({ team, filters }) {
  const [month, setMonth] = useState(thisMonth());
  const from = useLoad(`/hr/attendance/month?month=${month}${queryOf(filters)}`);
  const dialog = useDialog();
  const [run] = useAction();
  return (
    <Card>
      <div className="toolbar">
        <input type="month" aria-label="Month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        {!team && from.data && (from.data.locked ? <Btn onClick={() => dialog.open('unlock')}>Unlock month</Btn> : <Btn onClick={() => run(() => api.post('/hr/attendance/locks', { month, locked: true }), 'Month locked', from.reload)}>Lock month</Btn>)}
        {!team && <a href={`/api/hr/reports/attendance?month=${month}&format=xlsx`}>Download summary</a>}
      </div>
      <Loaded from={from}>{(view) => <MonthGrid view={view} />}</Loaded>
      {dialog.is('unlock') && <FormDialog title={`Unlock ${month}`} submit="Unlock" fields={[{ name: 'reason', label: 'Reason', type: 'textarea', required: true }]} onClose={dialog.close} onSaved={from.reload} onSubmit={(v) => api.post('/hr/attendance/locks', { month, locked: false, ...v })} />}
    </Card>
  );
}

function Corrections() {
  const from = useLoad('/hr/attendance/corrections');
  const [run, busy] = useAction();
  const dialog = useDialog();
  return (
    <Card>
      <Loaded from={from}>{(rows) => <Table empty="No correction requests" rows={rows} columns={[['full_name', 'Name'], ['work_date', 'Date', (r) => day(r.work_date)], ['requested_status', 'Asks for', (r) => <Status value={r.requested_status} />], ['reason', 'Reason'],
        ['act', '', (r) => <><Btn tone="primary" disabled={busy} onClick={() => run(() => api.post(`/hr/attendance/corrections/${r.id}`, { approve: true }), 'Corrected', from.reload)}>Approve</Btn> <Btn onClick={() => dialog.open('no', r)}>Reject</Btn></>]]} />}</Loaded>
      {dialog.is('no') && <FormDialog title="Reject this correction" submit="Reject" fields={[{ name: 'note', label: 'Reason', type: 'textarea', required: true }]} onClose={dialog.close} onSaved={from.reload} onSubmit={(v) => api.post(`/hr/attendance/corrections/${dialog.item.id}`, { approve: false, ...v })} />}
    </Card>
  );
}

export function AttendanceBoard({ team }) {
  const [tab, setTab] = useState('day');
  const [filters, setFilters] = useState({});
  return (
    <Page wide title={team ? 'Team attendance' : 'Attendance'}>
      <Tabs value={tab} onChange={setTab} tabs={[['day', 'Daily'], ['month', 'Monthly'], ['corrections', 'Corrections']]} />
      {!team && tab !== 'corrections' && <div className="toolbar"><Filters value={filters} onChange={setFilters} /></div>}
      {tab === 'day' && <Daily team={team} filters={filters} />}
      {tab === 'month' && <Monthly team={team} filters={filters} />}
      {tab === 'corrections' && <Corrections />}
    </Page>
  );
}
