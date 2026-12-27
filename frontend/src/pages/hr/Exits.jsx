import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../../api/client.js';
import { Btn, Card, Facts, FormDialog, Loaded, Page, Status, Table, day, label, money, today, useAction, useDialog, useLoad } from '../../components/kit.jsx';
import { NewDocument } from './Documents.jsx';
import { compensationBody, compensationFields, compensationInitial } from './Employees.jsx';

export function StartExtension({ employee, onClose, onSaved }) {
  const library = useLoad('/hr/documents/library').data;
  const navigate = useNavigate();
  if (!library) return null;
  const types = library.types.filter((t) => t.code.includes('EXTENSION') && !t.is_archived && (!t.category_ids?.length || t.category_ids.map(Number).includes(Number(employee.category_id))));
  const pay = compensationFields({}).filter((f) => !['effective_from', 'effective_to', 'status', 'reason'].includes(f.name)).map((f) => ({ ...f, when: (v) => v.change_pay && (!f.when || f.when(v)) }));
  const keys = pay.map((f) => f.name);
  return (
    <FormDialog wide title={`Extend ${employee.full_name}`} submit="Start extension" message="Extension started" intro={employee.end_date ? `Current end date: ${day(employee.end_date)}` : 'No end date is set at present.'}
      initial={{ ...compensationInitial(employee.current_compensation), effective_date: employee.end_date ?? today(), document_type_id: types[0]?.id }} onClose={onClose}
      fields={[{ name: 'new_end_date', label: 'New end date', type: 'date', required: true }, { name: 'effective_date', label: 'New terms apply from', type: 'date', required: true }, { name: 'document_type_id', label: 'Document', type: 'select', blank: 'No document', options: types.map((t) => [t.id, t.name]), hint: 'The extension applies once this is finished' }, { name: 'working_hours', label: 'New hours per day', type: 'number', step: 0.5, hint: 'Empty: unchanged' }, { name: 'reason', label: 'Reason', type: 'textarea', required: true, rows: 2 },
        { name: 'conditions', label: 'Revised conditions', type: 'textarea', rows: 2, hint: 'Available to templates as {{revised_conditions}}' }, { name: 'extra_clause_ids', label: 'Extra clauses for the document', type: 'checks', options: library.clauses.filter((c) => !c.is_archived).map((c) => [c.id, c.title]) }, { name: 'change_pay', label: 'Change the compensation', type: 'checkbox', wide: true }, ...pay]}
      onSubmit={async (v) => {
        const rest = Object.fromEntries(Object.entries(v).filter(([k]) => !keys.includes(k) && k !== 'change_pay'));
        const { data } = await api.post('/hr/extensions', { ...rest, employee_id: employee.id, compensation: v.change_pay ? compensationBody(Object.fromEntries(keys.map((k) => [k, v[k]]))) : null });
        if (data.generated_document_id) navigate(`/hr/documents/${data.generated_document_id}`);
        else await onSaved?.();
      }} />
  );
}

export function Extensions() {
  const from = useLoad('/hr/extensions');
  const dialog = useDialog();
  return (
    <Page wide title="Extensions" hint="Start one from an employee's page. New terms apply after approval, the finished document and the effective date.">
      <Card><Loaded from={from}>{(rows) => <Table empty="No extensions" rows={rows} columns={[['full_name', 'Name', (x) => <Link to={`/hr/employees/${x.employee_id}`}>{x.full_name}</Link>], ['previous_end_date', 'Previous end', (x) => day(x.previous_end_date)], ['new_end_date', 'New end', (x) => day(x.new_end_date)], ['effective_date', 'From', (x) => day(x.effective_date)], ['compensation', 'Pay', (x) => (x.compensation ? (x.compensation.is_applicable ? money(x.compensation.amount) : 'Unpaid') : 'Unchanged')], ['doc', 'Document', (x) => (x.generated_document_id ? <Link to={`/hr/documents/${x.generated_document_id}`}>{label(x.document_state)}</Link> : 'None')], ['status', 'Status', (x) => <Status value={x.status} />], ['act', '', (x) => ['pending_approval', 'pending_document', 'scheduled'].includes(x.status) && <Btn onClick={() => dialog.open('cancel', x)}>Cancel extension</Btn>]]} />}</Loaded></Card>
      {dialog.is('cancel') && <FormDialog title={`Cancel the extension of ${dialog.item.full_name}`} submit="Cancel extension" fields={[{ name: 'reason', label: 'Reason', type: 'textarea', required: true }]} onClose={dialog.close} onSaved={from.reload} onSubmit={(v) => api.post(`/hr/extensions/${dialog.item.id}/cancel`, v)} />}
    </Page>
  );
}

const KINDS = [['termination', 'Termination'], ['resignation', 'Resignation'], ['completion', 'Completion']];
const exitDocs = (types, categoryId) => types.filter((t) => t.stage === 'exit' && !t.is_archived && (!t.category_ids?.length || t.category_ids.map(Number).includes(Number(categoryId)))).map((t) => [t.code, t.name]);

export function StartExit({ employee, onClose }) {
  const library = useLoad('/hr/documents/library').data;
  const reasons = useLoad('/hr/exits').body?.reasons;
  const navigate = useNavigate();
  if (!library || !reasons) return null;
  return (
    <FormDialog wide title={`End the engagement of ${employee.full_name}`} submit="Start exit" message="Exit started" intro="The record is kept. Access ends when the exit is completed, or the day after the last working date." initial={{ notice_date: today(), last_working_date: today(), documents: [] }} onClose={onClose}
      fields={[{ name: 'kind', label: 'Type', type: 'select', required: true, options: KINDS }, { name: 'reason', label: 'Reason', type: 'select', required: true, options: reasons.map((r) => [r, r]) }, { name: 'notice_date', label: 'Notice date', type: 'date', required: true }, { name: 'last_working_date', label: 'Last working date', type: 'date', required: true }, { name: 'remarks', label: 'Internal remarks', type: 'textarea', hint: 'Not shown to the employee' }, { name: 'file_id', label: 'Supporting file', type: 'file', purpose: 'exit' },
        { name: 'documents', label: 'Documents to issue', type: 'checks', options: exitDocs(library.types, employee.category_id), hint: 'Only what you tick is expected. Nothing is created or emailed automatically.' }]}
      onSubmit={async (v) => { const { data } = await api.post('/hr/exits', { ...v, employee_id: employee.id }); navigate(`/hr/exits/${data.id}`); }} />
  );
}

export function Exits() {
  const from = useLoad('/hr/exits');
  return (
    <Page wide title="Exits" hint="Start one from an employee's page. Resignation requests from employees also appear here.">
      <Card><Loaded from={from}>{(rows) => <Table empty="No exits" rows={rows} columns={[['full_name', 'Name', (x) => <Link className="doc-link" to={`/hr/exits/${x.id}`}>{x.full_name}</Link>], ['kind', 'Type', (x) => label(x.kind)], ['reason', 'Reason'], ['last_working_date', 'Last day', (x) => day(x.last_working_date)], ['open_items', 'Open items', (x) => (x.status === 'in_progress' ? x.open_items : '—')], ['status', 'Status', (x) => <Status value={x.status} />]]} />}</Loaded></Card>
    </Page>
  );
}

export function ExitPage() {
  const { id } = useParams();
  const from = useLoad(`/hr/exits/${id}`);
  const [run, busy] = useAction();
  const dialog = useDialog();
  const [create, setCreate] = useState(null);
  const url = `/hr/exits/${id}`;
  return (
    <Loaded from={from}>
      {(x) => {
        const open = x.status === 'in_progress';
        const names = Object.fromEntries(x.available_documents.map((t) => [t.code, t.name]));
        const s = x.settlement;
        return (
          <Page wide title={<span className="title-with-badges">{label(x.kind)}: {x.employee.full_name} <Status value={x.status} /></span>} hint={<Link to={`/hr/employees/${x.employee.id}`}>{x.employee.employee_code}, {x.employee.designation}</Link>}
            actions={<>
              {x.status === 'requested' && <Btn small={false} tone="primary" onClick={() => dialog.open('edit')}>Accept resignation</Btn>}
              {open && <Btn small={false} onClick={() => dialog.open('edit')}>Change date or documents</Btn>}
              {(open || x.status === 'requested') && <Btn small={false} tone="danger-ghost" onClick={() => dialog.open('cancel')}>{open ? 'Cancel exit' : 'Decline'}</Btn>}
              {open && <Btn small={false} tone="primary" disabled={busy} onClick={() => run(() => api.post(`${url}/complete`), 'Exit completed. Access has ended.', from.reload)}>Complete exit</Btn>}
            </>}>
            <div className="columns">
              <Card title="Details"><Facts items={[['Reason', x.reason], ['Joined', day(x.employee.joining_date)], ['Notice date', day(x.notice_date)], ['Last working date', day(x.last_working_date)], ['Scheduled end', day(x.scheduled_end_date)], ['Completed', day(x.completed_at)], ['Remarks', x.remarks && <span className="pre-wrap">{x.remarks}</span>]]} /></Card>
              {(open || x.issued.length > 0) && <Card title="Exit documents">
                {!x.documents.length && !x.issued.length && <p className="muted">None chosen.</p>}
                <ul className="plain-list">
                  {x.issued.map((d) => <li key={d.id}><Link to={`/hr/documents/${d.id}`}>{d.title}</Link><Status value={d.status} /></li>)}
                  {open && x.documents.filter((c) => !x.issued.some((d) => d.code === c)).map((c) => <li key={c}><span>{names[c] ?? c}</span><Btn onClick={() => setCreate(c)}>Create</Btn></li>)}
                </ul>
              </Card>}
            </div>
            {x.status !== 'requested' && x.clearances.length > 0 && (
              <Card title="Clearance">
                <Table rows={x.clearances} columns={[['title', 'Item', (c) => <>{c.title}{c.blocked && <div className="cell-sub text-danger">{c.blocked}</div>}{c.note && <div className="cell-sub">{c.note}</div>}</>], ['cleared_at', 'Cleared', (c) => (c.cleared_at ? `${day(c.cleared_at)}, ${c.cleared_by_name ?? ''}` : 'Open')],
                  ['act', '', (c) => open && (c.cleared_at ? <Btn disabled={busy} onClick={() => run(() => api.put(`${url}/clearances/${c.item_key}`, { cleared: false }), null, from.reload)}>Reopen</Btn> : <Btn disabled={busy} onClick={() => (c.blocked ? dialog.open('clear', c) : run(() => api.put(`${url}/clearances/${c.item_key}`, { cleared: true }), 'Cleared', from.reload))}>Clear</Btn>)]]} />
              </Card>
            )}
            {x.status !== 'requested' && <Card title="Final settlement" actions={open && <Btn tone="primary" disabled={busy} onClick={() => run(() => api.post(`${url}/settlement`), 'Settlement calculated', from.reload)}>{s ? 'Calculate again' : 'Calculate'}</Btn>}>
              {!s ? <p className="muted">Not calculated yet. Add leave encashment, recoveries or other dues as payroll adjustments for the last month first.</p> : <>
                <Table rowKey={(l) => `${l.label}${l.amount}`} rows={s.lines} columns={[['label', 'Item'], ['note', 'Note'], ['amount', 'Amount', (l) => money(l.kind === 'deduction' ? -l.amount : l.amount)]]} />
                <Facts items={[['Net for ' + s.month, <strong key="n">{money(s.net)}</strong>], ['Leave left', s.leave.map((l) => `${l.name} ${l.available}`).join(', ')]]} />
                {s.exceptions.map((e) => <p key={e.message} className="text-danger small">{e.message}</p>)}
                <p className="hint">It is paid through the payroll for {s.month}.</p>
              </>}
            </Card>}
            {dialog.is('edit') && <FormDialog title={open ? 'Change exit' : 'Accept resignation'} initial={x} fields={[{ name: 'last_working_date', label: 'Last working date', type: 'date', required: true, wide: true }, { name: 'documents', label: 'Documents to issue', type: 'checks', options: x.available_documents.map((t) => [t.code, t.name]) }, ...(open ? [{ name: 'remarks', label: 'Internal remarks', type: 'textarea' }] : [])]} onClose={dialog.close} onSaved={from.reload} onSubmit={(v) => api.put(url, v)} />}
            {dialog.is('cancel') && <FormDialog title={open ? 'Cancel this exit' : 'Decline the resignation'} submit="Confirm" fields={[{ name: 'reason', label: 'Reason', type: 'textarea', required: true }]} onClose={dialog.close} onSaved={from.reload} onSubmit={(v) => api.post(`${url}/cancel`, v)} />}
            {dialog.is('clear') && <FormDialog title={`Clear "${dialog.item.title}" anyway?`} submit="Clear with note" intro={`${dialog.item.blocked}. Your note is kept in the audit log.`} fields={[{ name: 'note', label: 'Why is this acceptable?', type: 'textarea', required: true }]} onClose={dialog.close} onSaved={from.reload} onSubmit={(v) => api.put(`${url}/clearances/${dialog.item.item_key}`, { cleared: true, ...v })} />}
            {create && <NewDocument employeeId={x.employee.id} typeCode={create} onClose={() => setCreate(null)} />}
          </Page>
        );
      }}
    </Loaded>
  );
}
