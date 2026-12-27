import { useState } from 'react';
import { api } from '../../api/client.js';
import { Btn, Card, Dialog, Facts, FormDialog, Loaded, Page, Status, Table, day, fileUrl, label, thisMonth, useAction, useDialog, useLoad } from '../../components/kit.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { Filters, queryOf } from './Attendance.jsx';

export const periodText = (p) => (p.period_start === p.period_end ? day(p.period_start) : `${day(p.period_start)} to ${day(p.period_end)}`);

export function TimesheetView({ id, onClose, children }) {
  const from = useLoad(`/hr/timesheets/${id}`);
  return (
    <Dialog wide title="Timesheet" onClose={onClose}>
      <Loaded from={from}>
        {(t) => (
          <>
            <Facts items={[['Employee', t.employee_name], ['Period', periodText(t)], ['Status', <Status key="s" value={t.status} />], ['Hours', `${t.total_hours} (${t.required_hours} required per day)`], t.review_note && ['Review note', t.review_note]]} />
            <Table empty="No tasks were entered" rows={t.entries} columns={[['work_date', 'Date', (e) => day(e.work_date)], ['task_title', 'Task', (e) => <><strong>{e.task_title}</strong><div className="cell-sub">{e.project}</div><div className="pre-wrap">{e.description}</div></>], ['work_completed', 'Completed'], ['hours', 'Hours'], ['work_status', 'State', (e) => label(e.work_status)], ['remarks', 'Remarks'], ['file', 'File', (e) => (e.file_id ? <a href={fileUrl(e.file_id)} target="_blank" rel="noreferrer">{e.file_name}</a> : '—')]]} />
            {children?.(t)}
          </>
        )}
      </Loaded>
      <div className="form-actions"><Btn small={false} onClick={onClose}>Close</Btn></div>
    </Dialog>
  );
}

export function TimesheetsBoard({ team }) {
  const { globalHas } = useAuth();
  const [month, setMonth] = useState(thisMonth());
  const [filters, setFilters] = useState({});
  const [only, setOnly] = useState('attention');
  const from = useLoad(`/hr/timesheets/team?month=${month}${queryOf(filters)}`);
  const [run, busy] = useAction();
  const view = useDialog();
  const act = useDialog();
  const done = async () => { view.close(); await from.reload(); };
  return (
    <Page wide title={team ? 'Team timesheets' : 'Timesheets'} hint="A missing timesheet is only flagged. It never marks anyone absent.">
      <div className="toolbar"><input type="month" aria-label="Month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />{!team && <Filters value={filters} onChange={setFilters} />}</div>
      <Loaded from={from}>
        {(people) => {
          const rows = people.flatMap((p) => p.periods.filter((x) => (only === 'attention' ? !x.final_outcome && ['submitted', 'missing', 'rejected', 'correction'].includes(x.status) : x.status !== 'upcoming')).map((x) => ({ ...x, key: `${p.id}:${x.period_start}`, employee_id: p.id, full_name: p.full_name })));
          return (
            <>
              <Card title="Summary"><Table empty="Nobody to show" rows={people} columns={[['full_name', 'Name'], ['department', 'Department'], ['expected', 'Expected'], ['submitted', 'To review'], ['approved', 'Approved'], ['rejected', 'Returned'], ['missing', 'Missing'], ['hours', 'Approved hours']]} /></Card>
              <Card title="Timesheets" actions={<select aria-label="Show" value={only} onChange={(e) => setOnly(e.target.value)}><option value="attention">Needing attention</option><option value="all">All</option></select>}>
                <Table rowKey={(r) => r.key} empty="Nothing needs attention" rows={rows} columns={[['full_name', 'Name'], ['period', 'Period', periodText], ['total_hours', 'Hours'], ['status', 'Status', (r) => <><Status value={r.status} />{r.late && <span className="cell-sub"> late</span>}{r.final_outcome && <div className="cell-sub">HR: {r.final_outcome}</div>}</>],
                  ['act', '', (r) => <>{r.id && <Btn onClick={() => view.open('view', r)}>Open</Btn>} {!team && r.status !== 'approved' && <Btn onClick={() => act.open('finalise', r)}>Decide</Btn>}</>]]} />
              </Card>
            </>
          );
        }}
      </Loaded>
      {view.is('view') && (
        <TimesheetView id={view.item.id} onClose={view.close}>
          {(t) => t.status === 'submitted' && globalHas('timesheet_approval') && (
            <div className="form-actions">
              <Btn small={false} onClick={() => { act.open('review', { id: t.id, decision: 'rejected' }); view.close(); }}>Reject</Btn>
              <Btn small={false} onClick={() => { act.open('review', { id: t.id, decision: 'correction' }); view.close(); }}>Return for correction</Btn>
              <Btn small={false} tone="primary" disabled={busy} onClick={() => run(() => api.post(`/hr/timesheets/${t.id}/review`, { decision: 'approved' }), 'Approved', done)}>Approve</Btn>
            </div>
          )}
        </TimesheetView>
      )}
      {act.is('review') && <FormDialog title={act.item.decision === 'rejected' ? 'Reject timesheet' : 'Return for correction'} submit="Send" fields={[{ name: 'note', label: 'What needs to change', type: 'textarea', required: true }]} onClose={act.close} onSaved={from.reload} onSubmit={(v) => api.post(`/hr/timesheets/${act.item.id}/review`, { decision: act.item.decision, ...v })} />}
      {act.is('finalise') && <FormDialog title={`HR decision: ${act.item.full_name}, ${periodText(act.item)}`} intro="Use this before payroll when a timesheet is missing or unresolved." fields={[
        { name: 'outcome', label: 'Decision', type: 'select', noBlank: true, options: [['accepted', 'Accept as it is'], ['excused', 'Excuse it: no effect on pay'], ['unpaid', 'Unpaid (only where pay depends on timesheets)']] }, { name: 'reason', label: 'Reason', type: 'textarea', required: true }]}
        onClose={act.close} onSaved={from.reload} onSubmit={(v) => api.post('/hr/timesheets/finalise', { employee_id: act.item.employee_id, period_start: act.item.period_start, ...v })} />}
    </Page>
  );
}
