import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../../api/client.js';
import { Btn, Card, Dialog, Facts, FormDialog, Loaded, Page, Stats, Status, Table, day, money, thisMonth, today, useAction, useDialog, useLoad, usePeople } from '../../components/kit.jsx';
import { Alert } from '../../components/ui.jsx';

export function Payroll() {
  const from = useLoad('/hr/payroll');
  const [month, setMonth] = useState(thisMonth());
  const navigate = useNavigate();
  return (
    <Page title="Payroll">
      <Card title="Open a month"><div className="toolbar"><input type="month" aria-label="Month" max={thisMonth()} value={month} onChange={(e) => setMonth(e.target.value)} /><Btn small={false} tone="primary" disabled={!month} onClick={() => navigate(`/hr/payroll/${month}`)}>Open</Btn></div></Card>
      <Card title="Months"><Loaded from={from}>{(rows) => <Table empty="No payroll yet" rows={rows} columns={[['month', 'Month', (r) => <Link className="doc-link" to={`/hr/payroll/${r.month}`}>{r.month}</Link>], ['people', 'People'], ['net', 'Net total', (r) => money(r.net)], ['unpaid', 'Not yet paid', (r) => (r.status === 'finalised' ? r.unpaid : '—')], ['status', 'Status', (r) => <Status value={r.status} />]]} />}</Loaded></Card>
    </Page>
  );
}

export function PayLines({ entry }) {
  return <Table rowKey={(l) => `${l.label}${l.amount}${l.note}`} rows={entry.calculation.lines} empty="Nothing to pay" columns={[['label', 'Item'], ['note', 'Note'], ['amount', 'Amount', (l) => money(l.kind === 'deduction' ? -l.amount : l.amount)]]} />;
}

export function PayrollMonth() {
  const { month } = useParams();
  const from = useLoad(`/hr/payroll/${month}`);
  const people = usePeople();
  const [run, busy] = useAction();
  const dialog = useDialog();
  const [only, setOnly] = useState('all');
  const common = { onClose: dialog.close, onSaved: from.reload };
  return (
    <Loaded from={from}>
      {({ run: r, entries, adjustments }) => {
        const draft = !r || r.status === 'draft';
        const final = r?.status === 'finalised';
        const blocked = entries.filter((e) => e.exceptions.some((x) => x.blocking));
        const total = (k) => entries.reduce((n, e) => n + e[k], 0);
        const shown = only === 'exceptions' ? entries.filter((e) => e.exceptions.length) : only === 'interns' ? entries.filter((e) => e.snapshot.is_intern) : entries;
        return (
          <Page wide title={<span className="title-with-badges">Payroll {month} {r && <Status value={r.status} />}</span>} hint={draft ? 'Uses the attendance, leave, timesheets and claims recorded so far. Calculate again after changing any of them.' : 'Amounts are fixed. Record differences as adjustments in a later month.'}
            actions={<>
              {draft && <Btn small={false} onClick={() => dialog.open('adjust')}>Add adjustment</Btn>}
              {draft && <Btn small={false} disabled={busy} onClick={() => run(() => api.post(`/hr/payroll/${month}/calculate`), 'Calculated', from.reload)}>{r ? 'Calculate again' : 'Calculate'}</Btn>}
              {r?.status === 'draft' && <Btn small={false} tone="primary" onClick={() => dialog.open('finalise')}>Finalise</Btn>}
              {r && <a className="btn btn-ghost" href={`/api/hr/reports/payroll?month=${month}&format=xlsx`}>Export register</a>}
            </>}>
            {r?.status === 'pending_approval' && <Alert tone="info">Waiting for approval. See <Link to="/approvals">Approvals</Link>.</Alert>}
            {draft && blocked.length > 0 && <Alert tone="warning" title={`${blocked.length} person(s) have something to resolve`}>Fix these before finalising, or accept them with a reason.</Alert>}
            {r && <Stats items={[['People', entries.length], ['Gross', money(total('gross'))], ['Deductions', money(total('deductions'))], ['Net', money(total('net')), 'good']]} />}
            {r && (
              <Card title="People" actions={<select aria-label="Show" value={only} onChange={(e) => setOnly(e.target.value)}><option value="all">Everyone</option><option value="interns">Interns</option><option value="exceptions">With exceptions</option></select>}>
                <Table rows={shown} columns={[['name', 'Name', (e) => <><strong>{e.snapshot.full_name}</strong><div className="cell-sub">{e.snapshot.employee_code}, {e.snapshot.category}</div>{e.exceptions.map((x) => <div key={x.message} className={`cell-sub ${x.blocking ? 'text-danger' : ''}`}>{x.message}</div>)}</>], ['unpaid', 'Unpaid days', (e) => e.calculation.days.unpaid], ['gross', 'Gross', (e) => money(e.gross)], ['deductions', 'Deductions', (e) => money(e.deductions)], ['reimb', 'Claims', (e) => money(e.calculation.reimbursements)], ['net', 'Net', (e) => <strong>{money(e.net)}</strong>], ['paid', 'Payment', (e) => (e.paid_on ? <>{day(e.paid_on)}<div className="cell-sub">{e.payment_reference}</div></> : e.is_held ? <Status value="hold" /> : final && e.net > 0 ? 'Not paid' : '—')],
                  ['act', '', (e) => <><Btn onClick={() => dialog.open('lines', e)}>Details</Btn> {final && <a className="btn btn-ghost btn-sm" href={`/api/hr/payroll/entries/${e.id}/payslip`}>Payslip</a>} {final && !e.paid_on && e.net > 0 && <Btn onClick={() => dialog.open('pay', e)}>Record payment</Btn>}</>]]} />
              </Card>
            )}
            <Card title="Adjustments"><Table empty="No adjustments" rows={adjustments} columns={[['full_name', 'Name'], ['label', 'Item'], ['amount', 'Amount', (a) => money(a.amount)], ['reason', 'Reason'], ['act', '', (a) => draft && <Btn disabled={busy} onClick={() => run(() => api.del(`/hr/payroll/adjustments/${a.id}`), 'Removed. Calculate again.', from.reload)}>Remove</Btn>]]} /></Card>

            {dialog.is('lines') && <Dialog wide title={dialog.item.snapshot.full_name} onClose={dialog.close}><PayLines entry={dialog.item} /><Facts items={Object.entries(dialog.item.calculation.days).map(([k, v]) => [`${k.replace('_', ' ')} days`, v])} /><div className="form-actions"><Btn small={false} onClick={dialog.close}>Close</Btn></div></Dialog>}
            {dialog.is('adjust') && <FormDialog title={`Adjustment for ${month}`} message="Added. Calculate again." fields={[{ name: 'employee_id', label: 'Employee', type: 'select', required: true, options: people }, { name: 'label', label: 'Shown on the payslip as', required: true, suggest: ['Bonus', 'Incentive', 'Leave encashment', 'Advance recovery', 'Asset recovery', 'Arrears'] }, { name: 'amount', label: 'Amount (₹)', type: 'number', step: 0.01, required: true, hint: 'Use a minus sign for a deduction' }, { name: 'reason', label: 'Reason', type: 'textarea', required: true }]} onSubmit={(v) => api.post('/hr/payroll/adjustments', { ...v, month })} {...common} />}
            {dialog.is('finalise') && <FormDialog title={`Finalise payroll for ${month}?`} submit="Finalise" message={null} intro="It is calculated once more, then the amounts and this month's attendance are locked, and payslips become available. This cannot be undone." fields={[...(blocked.length || month >= thisMonth() ? [{ name: 'accept_exceptions', label: blocked.length ? `Accept the exceptions of ${blocked.length} person(s)` : 'Finalise before the month is over', type: 'checkbox', wide: true }] : []), { name: 'reason', label: 'Reason', type: 'textarea', when: (v) => v.accept_exceptions, required: true }]} onSubmit={(v) => api.post(`/hr/payroll/${month}/finalise`, v)} {...common} />}
            {dialog.is('pay') && <FormDialog title={`Pay ${dialog.item.snapshot.full_name} ${money(dialog.item.net)}`} submit="Record payment" intro="This records a payment you have made. It does not move money." initial={{ paid_on: today() }} fields={[{ name: 'paid_on', label: 'Paid on', type: 'date', required: true }, { name: 'payment_reference', label: 'Reference' }, ...(dialog.item.is_held ? [{ name: 'release_hold', label: 'Release the hold', type: 'checkbox', wide: true }, { name: 'reason', label: 'Reason', type: 'textarea', required: true }] : [])]} onSubmit={(v) => api.post(`/hr/payroll/entries/${dialog.item.id}/pay`, v)} {...common} />}
          </Page>
        );
      }}
    </Loaded>
  );
}
