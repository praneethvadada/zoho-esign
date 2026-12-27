import { useState } from 'react';
import { api } from '../../api/client.js';
import { Btn, Card, FormDialog, Loaded, Page, Table, Tabs, day, options, useAction, useDialog, useLoad, usePeople } from '../../components/kit.jsx';
import { POLICY, WEEKDAYS } from './Employees.jsx';

const NAME = { name: 'name', label: 'Name', required: true, max: 150 };
const weekdays = (d) => WEEKDAYS.filter(([n]) => d?.includes(n)).map(([, t]) => t).join(', ');
const yes = (v) => (v ? 'Yes' : 'No');
const lines = (t) => String(t ?? '').split('\n').map((s) => s.trim()).filter(Boolean);

/** kind → title, table columns and form. read/write convert between the record and the form. */
function lists(m, people, docTypes) {
  return {
    departments: { title: 'Departments', columns: [['description', 'Description'], ['head', 'Head', (r) => people.find(([v]) => v === r.head_employee_id)?.[1] ?? '—']], fields: [NAME, { name: 'head_employee_id', label: 'Head', type: 'select', blank: 'Not set', options: people }, { name: 'description', label: 'Description', type: 'textarea' }] },
    designations: { title: 'Designations', columns: [['description', 'Description']], fields: [NAME, { name: 'description', label: 'Description', type: 'textarea' }] },
    branches: { title: 'Locations', columns: [['address', 'Address']], fields: [NAME, { name: 'address', label: 'Address', type: 'textarea' }] },
    employment_categories: {
      title: 'Employment categories', columns: [['is_intern', 'Interns', (r) => yes(r.is_intern)], ['hours', 'Hours per day', (r) => r.policies.working_hours], ['days', 'Working days', (r) => weekdays(r.policies.work_days)], ['ts', 'Timesheet', (r) => (r.policies.timesheet_required === false ? 'Not required' : r.policies.timesheet_frequency ?? 'daily')]],
      fields: [NAME, { name: 'is_intern', label: 'People in this category are interns', type: 'checkbox' }, { name: 'work_days', label: 'Working days', type: 'checks', options: WEEKDAYS }, ...POLICY, { heading: 'Leave per year', name: 'h1' }, ...m.leave_types.filter((t) => !t.is_archived).map((t) => ({ name: `quota_${t.code}`, label: t.name, type: 'number', min: 0, step: 0.5, hint: `Empty uses ${t.annual_quota === null ? 'no limit' : Number(t.annual_quota)}` })),
        { name: 'joining_tasks', label: 'Joining checklist (one per line)', type: 'textarea', rows: 6 }, { name: 'joining_documents', label: 'Documents to prepare on joining', type: 'checks', options: docTypes.filter((t) => t.stage === 'entry').map((t) => [t.code, t.name]) }],
      blank: { work_days: [1, 2, 3, 4, 5], working_hours: 8, probation_days: 0, notice_days: 30, payroll_divisor: 'calendar_days', payroll_fixed_days: 30, timesheet_frequency: 'daily', timesheet_hours: 8, timesheet_deadline_days: 1, timesheet_correction_days: 7, timesheet_required: true, attendance_required: true, extension_allowed: true, joining_documents: [] },
      read: (r) => ({ ...r.policies, name: r.name, is_intern: r.is_intern, joining_tasks: (r.policies.joining_tasks ?? []).join('\n'), ...Object.fromEntries(Object.entries(r.policies.leave_quotas ?? {}).map(([k, v]) => [`quota_${k}`, v])) }),
      write: ({ name, is_intern: isIntern, joining_tasks: tasks, ...v }) => ({ name, is_intern: isIntern, policies: { ...Object.fromEntries(Object.entries(v).filter(([k, x]) => !k.startsWith('quota_') && x !== undefined && x !== '')), joining_tasks: lines(tasks), leave_quotas: Object.fromEntries(Object.entries(v).filter(([k, x]) => k.startsWith('quota_') && x !== undefined && x !== '').map(([k, x]) => [k.slice(6), Number(x)])) } }),
    },
    shifts: {
      title: 'Shifts', columns: [['time', 'Time', (r) => (r.start_time ? `${r.start_time.slice(0, 5)} to ${r.end_time?.slice(0, 5)}` : 'Flexible')], ['required_hours', 'Hours', (r) => Number(r.required_hours)], ['break_minutes', 'Break (min)'], ['grace_minutes', 'Grace (min)'], ['work_days', 'Days', (r) => weekdays(r.work_days)]], blank: { work_days: [1, 2, 3, 4, 5], required_hours: 8, break_minutes: 60, grace_minutes: 15 },
      fields: [NAME, { name: 'required_hours', label: 'Required hours', type: 'number', step: 0.25, required: true }, { name: 'start_time', label: 'Starts', type: 'time' }, { name: 'end_time', label: 'Ends', type: 'time' }, { name: 'break_minutes', label: 'Break (minutes)', type: 'number' }, { name: 'grace_minutes', label: 'Grace period (minutes)', type: 'number' }, { name: 'effective_date', label: 'In use from', type: 'date' }, { name: 'work_days', label: 'Working days', type: 'checks', options: WEEKDAYS }],
    },
    holidays: { title: 'Holidays', columns: [['holiday_date', 'Date', (r) => day(r.holiday_date)], ['branch', 'Location', (r) => m.branches.find((b) => b.id === r.branch_id)?.name ?? 'All']], fields: [NAME, { name: 'holiday_date', label: 'Date', type: 'date', required: true }, { name: 'branch_id', label: 'Location', type: 'select', blank: 'All locations', options: options(m.branches) }] },
    leave_types: {
      title: 'Leave types', columns: [['is_paid', 'Paid', (r) => yes(r.is_paid)], ['annual_quota', 'Days a year', (r) => (r.annual_quota === null ? 'No limit' : Number(r.annual_quota))], ['accrual', 'Earned', (r) => (r.accrual === 'monthly' ? 'Monthly' : 'At the start')], ['needs_hr', 'HR must approve', (r) => yes(r.needs_hr)]], blank: { is_paid: true },
      fields: [NAME, { name: 'annual_quota', label: 'Days a year', type: 'number', step: 0.5, hint: 'Empty: no balance is kept' }, { name: 'accrual', label: 'Earned', type: 'select', noBlank: true, options: [['annual', 'At the start of the year'], ['monthly', 'Month by month']] }, { name: 'is_paid', label: 'Paid leave', type: 'checkbox' }, { name: 'needs_hr', label: 'HR must also approve', type: 'checkbox' }],
      write: (v) => ({ ...v, annual_quota: v.annual_quota ?? null }),
    },
  };
}

export function Masters() {
  const from = useLoad('/hr/masters');
  const types = useLoad('/hr/documents/library').data?.types ?? [];
  const people = usePeople();
  const [kind, setKind] = useState('departments');
  const dialog = useDialog();
  const [run, busy] = useAction();
  return (
    <Page wide title="Organisation lists" hint="Used across employees, attendance and leave. Entries are archived, never deleted.">
      <Loaded from={from}>
        {(m) => {
          const all = lists(m, people, types);
          const def = all[kind];
          const read = def.read ?? ((r) => r);
          const write = def.write ?? ((v) => v);
          const body = (r) => Object.fromEntries(Object.entries(write({ ...Object.fromEntries(def.fields.filter((f) => f.name && !f.heading).map((f) => [f.name, f.type === 'checkbox' ? Boolean(read(r)[f.name]) : (read(r)[f.name] ?? undefined)])) })));
          const item = dialog.item;
          return (
            <>
              <Tabs value={kind} onChange={setKind} tabs={Object.entries(all).map(([k, v]) => [k, v.title])} />
              <Card title={def.title} actions={<Btn tone="primary" onClick={() => dialog.open('edit', null)}>Add</Btn>}>
                <Table rows={m[kind]} columns={[['name', 'Name', (r) => <>{r.name}{r.is_archived ? <span className="badge badge-muted">Archived</span> : null}</>], ...def.columns, ['act', '', (r) => <><Btn onClick={() => dialog.open('edit', r)}>Edit</Btn> <Btn disabled={busy} onClick={() => run(() => api.put(`/hr/masters/${kind}/${r.id}`, { ...body(r), is_archived: !r.is_archived }), r.is_archived ? 'Restored' : 'Archived', from.reload)}>{r.is_archived ? 'Restore' : 'Archive'}</Btn></>]]} />
              </Card>
              {dialog.is('edit') && <FormDialog wide={def.fields.length > 6} title={item ? `Edit ${item.name}` : `Add to ${def.title.toLowerCase()}`} fields={def.fields} initial={item ? read(item) : (def.blank ?? {})} onClose={dialog.close} onSaved={from.reload} onSubmit={(v) => { const sent = { ...write(v), is_archived: Boolean(item?.is_archived) }; return item ? api.put(`/hr/masters/${kind}/${item.id}`, sent) : api.post(`/hr/masters/${kind}`, sent); }} />}
            </>
          );
        }}
      </Loaded>
    </Page>
  );
}
