import { useState } from 'react';
import { Card, Loaded, Page, Table, day, label, options, thisMonth, useLoad, useMasters } from '../../components/kit.jsx';

const cell = (v) => (v === null || v === '' ? '—' : /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? day(v) : typeof v === 'string' && /^[a-z]+(_[a-z]+)+$/.test(v) ? label(v) : v);

export function Reports() {
  const reports = useLoad('/hr/reports');
  const masters = useMasters();
  const [key, setKey] = useState('employees');
  const [f, setF] = useState({ month: thisMonth(), from: `${thisMonth()}-01`, to: '', department_id: '' });
  const monthly = reports.data?.find((r) => r.key === key)?.monthly;
  const query = new URLSearchParams(Object.entries(monthly ? { month: f.month, department_id: f.department_id } : { from: f.from, to: f.to, department_id: f.department_id }).filter(([, v]) => v)).toString();
  const report = useLoad(`/hr/reports/${key}?${query}`);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <Page wide title="Reports">
      <Loaded from={reports}>
        {(list) => (
          <Card>
            <div className="toolbar">
              <select aria-label="Report" value={key} onChange={(e) => setKey(e.target.value)}>{list.map((r) => <option key={r.key} value={r.key}>{r.name}</option>)}</select>
              {monthly ? <input type="month" aria-label="Month" value={f.month} onChange={set('month')} /> : <><label className="inline-label">From <input type="date" value={f.from} onChange={set('from')} /></label><label className="inline-label">To <input type="date" value={f.to} onChange={set('to')} /></label></>}
              <select aria-label="Department" value={f.department_id} onChange={set('department_id')}><option value="">All departments</option>{options(masters?.departments).map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
              <span>Download: {['xlsx', 'csv', 'pdf'].map((x) => <a key={x} className="btn btn-ghost btn-sm" href={`/api/hr/reports/${key}?${query}&format=${x}`}>{{ xlsx: 'Excel', csv: 'CSV', pdf: 'PDF' }[x]}</a>)}</span>
            </div>
            <Loaded from={report}>{(d) => <><p className="hint">{d.rows.length} rows. Lists of people as they are now ignore the dates.</p><Table empty="Nothing in this period" rowKey={(_, i) => i} rows={d.rows} columns={d.columns.map((c) => [c.key, c.label, (r) => cell(r[c.key])])} /></>}</Loaded>
          </Card>
        )}
      </Loaded>
    </Page>
  );
}
