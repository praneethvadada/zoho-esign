import { useState } from 'react';
import { api } from '../../api/client.js';
import { Btn, Card, FormDialog, Loaded, Page, Tabs, useDialog, useLoad } from '../../components/kit.jsx';
import { Alert } from '../../components/ui.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { HistoryTable, PersonalFacts, WorkFacts } from '../hr/Employees.jsx';

/** Small lists are edited one per line, with commas between the parts. */
const LISTS = {
  emergency_contacts: { title: 'Emergency contacts', hint: 'One per line: name, relationship, phone', keys: ['name', 'relationship', 'phone'] },
  education: { title: 'Education', hint: 'One per line: qualification, institution, year, grade', keys: ['qualification', 'institution', 'year_completed', 'grade'] },
  skills: { title: 'Skills', hint: 'One per line: skill, level', keys: ['name', 'level'] },
};
const toText = (rows, keys) => rows.map((r) => keys.map((k) => r[k] ?? '').join(', ').replace(/(, )+$/, '')).join('\n');
const fromText = (text, keys) => String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const p = l.split(',').map((s) => s.trim()); return Object.fromEntries(keys.map((k, i) => [k, p[i] || (k === 'phone' ? '' : null)])); });

export function MyProfile() {
  const { ownHas } = useAuth();
  const from = useLoad('/hr/employees/me');
  const [tab, setTab] = useState('personal');
  const dialog = useDialog();
  const save = (body) => api.put('/hr/employees/me', body);
  const common = { onClose: dialog.close, onSaved: from.reload };
  return (
    <Page wide title="My profile" hint="Ask HR to change your employment details.">
      <Loaded from={from}>
        {(e) => (
          <>
            {e.missing_profile.length > 0 && <Alert tone="info" title="Please complete your profile">Still needed: {e.missing_profile.join(', ')}.</Alert>}
            <Tabs value={tab} onChange={setTab} tabs={[['personal', 'Personal'], ['work', 'Employment'], ['history', 'History']]} />
            {tab === 'personal' && <>
              {ownHas('self_service') && <div className="header-actions"><Btn onClick={() => dialog.open('contact')}>Edit contact details</Btn><Btn onClick={() => dialog.open('bank')}>Edit bank and PAN</Btn>{Object.entries(LISTS).map(([k, l]) => <Btn key={k} onClick={() => dialog.open(k)}>Edit {l.title.toLowerCase()}</Btn>)}</div>}
              <PersonalFacts e={e} />
            </>}
            {tab === 'work' && <WorkFacts e={e} />}
            {tab === 'history' && <Card title="Employment history"><HistoryTable rows={e.employment_history} /></Card>}
            {dialog.is('contact') && <FormDialog title="Contact details" initial={e} fields={[{ name: 'phone', label: 'Phone', type: 'tel', required: true }, { name: 'date_of_birth', label: 'Date of birth', type: 'date' }, { name: 'gender', label: 'Gender' }, { name: 'photo_file_id', label: 'Photo', type: 'file', purpose: 'photo' }, { name: 'address', label: 'Address', type: 'textarea' }]} onSubmit={save} {...common} />}
            {dialog.is('bank') && <FormDialog title="Bank and PAN" intro="Stored encrypted. Only you, HR and administrators can see them." initial={{ ...e.bank, pan: e.pan }} fields={[{ name: 'account_name', label: 'Account holder', required: true }, { name: 'account_number', label: 'Account number', required: true }, { name: 'ifsc', label: 'IFSC', required: true }, { name: 'bank_name', label: 'Bank', required: true }, { name: 'pan', label: 'PAN' }]} onSubmit={({ pan, ...bank }) => save({ bank, pan: pan || null })} {...common} />}
            {Object.entries(LISTS).map(([k, l]) => dialog.is(k) && <FormDialog key={k} title={l.title} initial={{ [k]: toText(e[k], l.keys) }} fields={[{ name: k, label: l.title, type: 'textarea', hint: l.hint, rows: 5 }]} onSubmit={(v) => save({ [k]: fromText(v[k], l.keys) })} {...common} />)}
          </>
        )}
      </Loaded>
    </Page>
  );
}
