/** Turning a template, clauses and an employee's details into document text. No database access. */
export const CONDITIONS = Object.freeze({
  always: 'Always', stipend: 'Stipend is paid', salary: 'Salary is paid', unpaid: 'Engagement is unpaid', fixed_term: 'Has an end date', open_ended: 'Has no end date',
  probation: 'Has a probation period', intern: 'Person is an intern', employee: 'Person is not an intern', nda: 'NDA terms are selected', assets: 'Asset terms are selected', extension: 'Document is an extension',
});

export const PLACEHOLDERS = Object.freeze([
  'employee_name', 'employee_id', 'employee_email', 'employee_address', 'designation', 'department', 'employment_category', 'joining_date', 'end_date', 'probation_end_date', 'manager_name', 'team_lead_name',
  'work_location', 'working_hours', 'salary_amount', 'stipend_amount', 'payment_frequency', 'company_name', 'company_address', 'signatory_name', 'signatory_designation', 'today',
  'previous_end_date', 'new_end_date', 'effective_date', 'extension_reason', 'revised_conditions', 'last_working_date', 'new_designation', 'new_department', 'asset_list', 'notes',
]);

const TOKEN = /\{\{\s*([a-z_]+)\s*\}\}/g;
export const placeholdersIn = (text) => [...new Set([...String(text ?? '').matchAll(TOKEN)].map((m) => m[1]))];

/** Values come from people's records: they must not be able to add placeholders or signature blocks. */
const plain = (v) => String(v ?? '').replace(/\{\{|\}\}|\[\[|\]\]|\*\*/g, '').replace(/[ \t]+/g, ' ').trim();

function applyConditions(text, flags) {
  let out = text;
  for (let i = 0; i < 5; i++) {
    const next = out.replace(/\{\{#if (!?)([a-z_]+)\}\}((?:(?!\{\{#if)[\s\S])*?)\{\{\/if\}\}/g, (_, not, key, inner) => (Boolean(flags[key]) !== Boolean(not) ? inner : ''));
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * @param {{body:string, required_fields?:string[]}} template
 * @param {{id:number, code:string, title:string, body:string, version:number, is_mandatory:boolean, condition_key:string}[]} clauses in template order
 * @param {{values:object, flags:object, optionalClauseIds?:number[]}} context
 */
export function compose(template, clauses, { values, flags, optionalClauseIds }) {
  const f = { always: true, ...flags };
  const used = clauses.filter((c) => f[c.condition_key] && (c.is_mandatory || !optionalClauseIds || optionalClauseIds.includes(Number(c.id))));
  const clauseText = used.map((c, i) => `## ${i + 1}. ${c.title}\n${c.body}`).join('\n\n');
  let body = String(template.body);
  body = body.includes('{{clauses}}') ? body.replace('{{clauses}}', () => clauseText) : clauseText ? `${body}\n\n${clauseText}` : body;
  body = applyConditions(body, f);
  const missing = new Set((template.required_fields ?? []).filter((k) => !plain(values[k])));
  // A missing value stays visible as {{name}}, so it cannot be overlooked; approval is refused until it is filled.
  body = body.replace(TOKEN, (token, key) => {
    const v = plain(values[key]);
    if (!v) missing.add(key);
    return v || token;
  });
  return { body: body.replace(/\n{3,}/g, '\n\n').trim(), missing: [...missing], clauses: used.map((c) => ({ id: Number(c.id), code: c.code, version: c.version })) };
}
