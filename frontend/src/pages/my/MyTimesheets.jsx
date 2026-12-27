import { useEffect, useState } from 'react';
import { api } from '../../api/client.js';
import { Btn, Card, Dialog, Field, Loaded, Page, Status, Table, day, thisMonth, useDialog, useLoad } from '../../components/kit.jsx';
import { Alert } from '../../components/ui.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import { TimesheetView, periodText } from '../hr/Timesheets.jsx';

const FIELDS = (p, policy) => [
  { name: 'work_date', label: 'Date', type: 'date', required: true, min: p.period_start, maxValue: p.period_end }, { name: 'project', label: 'Project' }, { name: 'task_title', label: 'Task', required: true }, { name: 'hours', label: 'Hours', type: 'number', step: 0.25, min: 0.25, maxValue: 24, required: true },
  { name: 'start_time', label: 'Start', type: 'time', required: policy.timesheet_needs_times }, { name: 'end_time', label: 'End', type: 'time', required: policy.timesheet_needs_times }, { name: 'work_status', label: 'State', type: 'select', noBlank: true, options: [['completed', 'Completed'], ['in_progress', 'In progress'], ['blocked', 'Blocked']] }, { name: 'file_id', label: 'Attachment', type: 'file', purpose: 'timesheet' },
  { name: 'description', label: 'Description', type: 'textarea', rows: 2 }, { name: 'work_completed', label: 'Work completed', type: 'textarea', rows: 2 }, { name: 'remarks', label: 'Remarks' },
];
const KEYS = ['work_date', 'project', 'task_title', 'hours', 'start_time', 'end_time', 'work_status', 'file_id', 'description', 'work_completed', 'remarks'];

function Editor({ period, policy, onClose, onSaved }) {
  const saved = useLoad(period.id ? `/hr/timesheets/${period.id}` : null);
  const blank = () => ({ work_date: period.period_start, work_status: 'completed', key: Math.random() });
  const [entries, setEntries] = useState(period.id ? null : [blank()]);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => { if (saved.data) setEntries(saved.data.entries.length ? saved.data.entries.map((e) => ({ ...Object.fromEntries(KEYS.map((k) => [k, e[k]])), key: e.id })) : [blank()]); }, [saved.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const total = (entries ?? []).reduce((n, e) => n + (Number(e.hours) || 0), 0);
  async function send(submit) {
    setBusy(true);
    setError(null);
    try {
      await api.put('/hr/timesheets/me', { work_date: period.period_start, submit, entries: entries.map(({ key, ...e }) => e) });
      toast.success(submit ? 'Timesheet submitted' : 'Draft saved');
      onClose();
      await onSaved();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  const problem = (i, name) => error?.details?.find((d) => d.path === `entries.${i}.${name}`)?.message;
  return (
    <Dialog wide title={`Timesheet: ${periodText(period)}`} onClose={onClose}>
      {period.review_note && <Alert tone="warning" title="Returned by your reviewer">{period.review_note}</Alert>}
      {error && <Alert tone="danger">{error.message}</Alert>}
      {!entries ? <Loaded from={saved}>{() => null}</Loaded> : entries.map((e, i) => (
        <div key={e.key} className="entry-box stack">
          <div className="form-grid">{FIELDS(period, policy).map((f) => <Field key={f.name} f={{ ...f, name: `${f.name}-${i}` }} value={e[f.name]} error={problem(i, f.name)} onChange={(v) => setEntries((s) => s.map((x, n) => (n === i ? { ...x, [f.name]: v } : x)))} />)}</div>
          {entries.length > 1 && <div><Btn onClick={() => setEntries((s) => s.filter((_, n) => n !== i))}>Remove task</Btn></div>}
        </div>
      ))}
      <div className="form-actions"><span className="muted">{total} hours, {policy.timesheet_hours} required per day</span><Btn small={false} onClick={() => setEntries((s) => [...s, blank()])}>Add task</Btn><Btn small={false} onClick={onClose}>Close</Btn><Btn small={false} disabled={busy} onClick={() => send(false)}>Save draft</Btn><Btn small={false} tone="primary" disabled={busy} onClick={() => send(true)}>Submit</Btn></div>
    </Dialog>
  );
}

export function MyTimesheets() {
  const [month, setMonth] = useState(thisMonth());
  const from = useLoad(`/hr/timesheets/me?month=${month}`);
  const dialog = useDialog();
  const editable = (p) => !p.final_outcome && ['due', 'draft', 'missing', 'rejected', 'correction'].includes(p.status);
  return (
    <Page title="Timesheets">
      <div className="toolbar"><input type="month" aria-label="Month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} /></div>
      <Loaded from={from}>
        {({ periods, policy }) => (
          <Card>
            <Table rowKey={(p) => p.period_start} empty="No timesheets are expected this month" rows={[...periods].reverse()} columns={[['period', 'Period', periodText], ['due', 'Submit by', (p) => day(p.due)], ['total_hours', 'Hours', (p) => p.total_hours || '—'], ['status', 'Status', (p) => <><Status value={p.status} />{p.review_note && <div className="cell-sub">{p.review_note}</div>}{p.final_outcome && <div className="cell-sub">Closed by HR: {p.final_outcome}</div>}</>],
              ['act', '', (p) => (editable(p) ? <Btn tone="primary" onClick={() => dialog.open('edit', p)}>{p.id ? 'Continue' : 'Fill in'}</Btn> : p.id && <Btn onClick={() => dialog.open('view', p)}>Open</Btn>)]]} />
            {dialog.is('edit') && <Editor period={dialog.item} policy={policy} onClose={dialog.close} onSaved={from.reload} />}
            {dialog.is('view') && <TimesheetView id={dialog.item.id} onClose={dialog.close} />}
          </Card>
        )}
      </Loaded>
    </Page>
  );
}
