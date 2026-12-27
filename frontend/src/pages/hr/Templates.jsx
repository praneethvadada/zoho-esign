import { useState } from 'react';
import { api } from '../../api/client.js';
import { Btn, Card, Dialog, FormDialog, Loaded, Page, Status, Table, Tabs, label, options, useAction, useDialog, useLoad, useMasters } from '../../components/kit.jsx';
import { Alert } from '../../components/ui.jsx';
import { formatDate } from '../../lib/format.js';
import { signingBody, signingFields, signingInitial } from './Documents.jsx';

const CLAUSE_CATEGORIES = ['Employment Terms', 'Internship Terms', 'Salary', 'Stipend', 'Confidentiality', 'Intellectual Property', 'Working Hours', 'Leave', 'Termination', 'Extension', 'Company Policies', 'Asset Management'];

export function Templates() {
  const from = useLoad('/hr/documents/library');
  const masters = useMasters();
  const [tab, setTab] = useState('templates');
  const dialog = useDialog();
  const [run, busy] = useAction();
  const [preview, setPreview] = useState(null);
  const categories = options(masters?.employment_categories);
  const catNames = (ids) => (ids?.length ? ids.map((i) => categories.find(([v]) => Number(v) === Number(i))?.[1]).filter(Boolean).join(', ') : 'All');
  const catField = { name: 'category_ids', label: 'For categories (none ticked = all)', type: 'checks', options: categories };

  async function showPreview(t) {
    await run(async () => {
      const res = await fetch('/api/hr/documents/library-tools/preview', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: JSON.stringify({ body: t.body, clause_ids: t.clause_ids }) });
      if (!res.ok) throw new Error((await res.json()).error.message);
      setPreview(URL.createObjectURL(await res.blob()));
    });
  }
  return (
    <Page wide title="Templates and clauses" hint="Every change is kept as a version. Documents already created do not change.">
      <Alert tone="warning" title="Have the wording reviewed">The supplied templates and clauses are a starting point, not legal advice. Ask a lawyer to review them before real use.</Alert>
      <Tabs value={tab} onChange={setTab} tabs={[['templates', 'Templates'], ['clauses', 'Clauses'], ['types', 'Document types']]} />
      <Loaded from={from}>
        {({ types, templates, clauses, conditions, placeholders }) => {
          const conditionOptions = Object.entries(conditions);
          const clauseOptions = clauses.filter((c) => !c.is_archived).map((c) => [c.id, `${c.title} (${c.code})`]);
          const FORMS = {
            templates: {
              add: 'Add template', blank: { format: 'text', clause_ids: [], required_fields: [], category_ids: [], body: '# TITLE\n\nDate: {{today}}\n\nDear {{employee_name}},\n\n{{clauses}}\n\n[[signature:company]] [[signature:employee]]' },
              fields: [{ name: 'name', label: 'Name', required: true }, { name: 'type_id', label: 'Document type', type: 'select', required: true, options: options(types) }, { name: 'format', label: 'Made from', type: 'select', noBlank: true, options: [['text', 'Text with placeholders'], ['pdf', 'A fixed PDF']], hint: 'A fixed PDF keeps its layout but is not filled in; place signature fields before sending.' }, { name: 'validity_days', label: 'Valid for (days)', type: 'number', min: 1, hint: 'Empty: does not expire' },
                { name: 'body', label: 'Text', type: 'textarea', rows: 18, mono: true, when: (v) => v.format === 'text', hint: `Placeholders: ${placeholders.map((p) => `{{${p}}}`).join(' ')}. Conditions: {{#if stipend}}…{{/if}}, or {{#if !stipend}}…{{/if}}, with ${conditionOptions.map(([k]) => k).join(', ')}. {{clauses}} is where the clauses go.` }, { name: 'file_id', label: 'PDF', type: 'file', purpose: 'template', when: (v) => v.format === 'pdf' },
                { name: 'clause_ids', label: 'Clauses, in the order ticked', type: 'checks', options: clauseOptions, when: (v) => v.format === 'text' }, { name: 'required_fields', label: 'Details that must be present', type: 'checks', options: placeholders.map((p) => [p, label(p)]) }, catField],
              columns: [['type_name', 'Type'], ['category_ids', 'Categories', (t) => catNames(t.category_ids)], ['clause_ids', 'Clauses', (t) => t.clause_ids.length], ['version', 'Version']],
            },
            clauses: {
              add: 'Add clause', blank: { condition_key: 'always', is_mandatory: true },
              fields: [{ name: 'title', label: 'Title', required: true }, ...(dialog.item?.id ? [] : [{ name: 'code', label: 'Code', hint: 'Empty: created automatically' }]), { name: 'category', label: 'Category', required: true, suggest: CLAUSE_CATEGORIES }, { name: 'condition_key', label: 'Use when', type: 'select', noBlank: true, options: conditionOptions }, { name: 'is_mandatory', label: 'Mandatory (always included when it applies)', type: 'checkbox', wide: true }, { name: 'body', label: 'Text', type: 'textarea', rows: 8, required: true, hint: 'The same placeholders as templates' }],
              columns: [['code', 'Code'], ['category', 'Category'], ['condition_key', 'Used when', (c) => conditions[c.condition_key]], ['is_mandatory', 'Mandatory', (c) => (c.is_mandatory ? 'Yes' : 'Optional')], ['version', 'Version']],
            },
            types: {
              add: 'Add document type', blank: { stage: 'entry', category_ids: [], ...signingInitial({ required: true, parties: ['company', 'employee'] }) }, read: (t) => ({ ...t, ...signingInitial(t.signing) }),
              write: ({ name, stage, category_ids: c, ...s }) => ({ name, stage, category_ids: c, signing: signingBody(s, dialog.item?.signing?.extra) }),
              fields: [{ name: 'name', label: 'Name', required: true }, { name: 'stage', label: 'Used for', type: 'select', noBlank: true, options: [['entry', 'Joining'], ['change', 'Changes'], ['exit', 'Exit']] }, ...signingFields, catField],
              columns: [['stage', 'Used for', (t) => ({ entry: 'Joining', change: 'Changes', exit: 'Exit' })[t.stage]], ['category_ids', 'Categories', (t) => catNames(t.category_ids)], ['signing', 'Signature', (t) => (t.signing.required ? t.signing.parties.map(label).join(t.signing.order === 'parallel' ? ' and ' : ', then ') : 'Not needed')]],
            },
          };
          const def = FORMS[tab];
          const rows = { templates, clauses, types }[tab];
          const read = def.read ?? ((r) => r);
          const write = def.write ?? ((v) => v);
          const values = (r) => Object.fromEntries(def.fields.map((f) => [f.name, f.type === 'checkbox' ? Boolean(read(r)[f.name]) : read(r)[f.name]]));
          const item = dialog.item;
          const save = (v) => { const body = { ...write(v), is_archived: Boolean(item?.is_archived) }; return item?.id ? api.put(`/hr/documents/library/${tab}/${item.id}`, body) : api.post(`/hr/documents/library/${tab}`, body); };
          return (
            <>
              <Card title={{ templates: 'Templates', clauses: 'Clause library', types: 'Document types' }[tab]} actions={<>{tab === 'templates' && <Btn onClick={() => dialog.open('word')}>Import from Word</Btn>}<Btn tone="primary" onClick={() => dialog.open('edit', null)}>{def.add}</Btn></>}>
                <Table rows={rows} columns={[['name', 'Name', (r) => <><strong>{r.name ?? r.title}</strong> {r.is_archived ? <Status value="archived" /> : null}</>], ...def.columns, ['act', '', (r) => <>
                  {tab === 'templates' && r.format === 'text' && <Btn disabled={busy} onClick={() => showPreview(r)}>Preview</Btn>} <Btn onClick={() => dialog.open('edit', r)}>Edit</Btn> {tab !== 'types' && <Btn onClick={() => dialog.open('versions', r)}>Versions</Btn>} {tab === 'templates' && <Btn onClick={() => dialog.open('edit', { ...r, id: undefined, name: `${r.name} (copy)` })}>Duplicate</Btn>} <Btn disabled={busy} onClick={() => run(() => api.put(`/hr/documents/library/${tab}/${r.id}`, { ...(tab === 'types' ? { ...r } : values(r)), is_archived: !r.is_archived }), r.is_archived ? 'Restored' : 'Archived', from.reload)}>{r.is_archived ? 'Restore' : 'Archive'}</Btn></>]]} />
              </Card>
              {dialog.is('edit') && <FormDialog wide title={item?.id ? `Edit ${item.name ?? item.title}` : def.add} fields={def.fields} initial={item ? read(item) : def.blank} onClose={dialog.close} onSaved={from.reload} onSubmit={save} />}
              {dialog.is('versions') && <Versions kind={tab} item={item} onClose={dialog.close} />}
              {dialog.is('word') && <FormDialog title="Import from Word" submit="Import" message={null} intro="The text becomes an editable template. Tables, images and exact formatting are not kept; to keep a layout exactly, add a template from a PDF instead." fields={[{ name: 'file_id', label: 'Word file (.docx)', type: 'file', purpose: 'template', wide: true }]} onClose={dialog.close} onSubmit={(v) => api.post('/hr/documents/library-tools/import-docx', v)} onSaved={(r) => dialog.open('edit', { ...def.blank, body: r.data.body })} />}
              {preview && <Dialog wide title="Preview with sample details" onClose={() => { URL.revokeObjectURL(preview); setPreview(null); }}><iframe className="pdf-embed" title="Template preview" src={preview} /><div className="form-actions"><Btn small={false} onClick={() => { URL.revokeObjectURL(preview); setPreview(null); }}>Close</Btn></div></Dialog>}
            </>
          );
        }}
      </Loaded>
    </Page>
  );
}

function Versions({ kind, item, onClose }) {
  const from = useLoad(`/hr/documents/library/${kind}/${item.id}/versions`);
  return <Dialog wide title={`Versions of ${item.name ?? item.title}`} onClose={onClose}><Loaded from={from}>{(rows) => <Table rowKey={(v) => v.version} rows={rows} columns={[['version', 'Version'], ['created_at', 'When', (v) => formatDate(v.created_at)], ['author', 'By', (v) => v.author ?? 'Supplied'], ['body', 'Text', (v) => <details><summary>Show</summary><div className="pre-wrap small">{v.content.body ?? 'PDF file'}</div></details>]]} />}</Loaded><div className="form-actions"><Btn small={false} onClick={onClose}>Close</Btn></div></Dialog>;
}
