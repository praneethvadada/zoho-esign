/**
 * Starting configuration: the lists, document library and email wording the
 * app needs to work on day one. It contains no people or sample records, and
 * it only adds what is missing, so edits made in the app are never overwritten.
 *
 * Document and clause wording is a starting point. Have it reviewed by a
 * lawyer before using it with real employees.
 */
import { query, withTransaction } from './pool.js';

const J = JSON.stringify;
const DAYS = [1, 2, 3, 4, 5];
const STAFF_DOCS = ['OFFER_LETTER', 'EMPLOYMENT_AGREEMENT', 'NDA', 'IT_POLICY'];
const STAFF_TASKS = ['Collect identity and address proof', 'Create work email account', 'Hand over equipment', 'Introduce to the team', 'Explain company policies'];
const policy = (extra) => ({ working_hours: 8, work_days: DAYS, probation_days: 0, notice_days: 30, timesheet_frequency: 'daily', joining_tasks: STAFF_TASKS, joining_documents: STAFF_DOCS, ...extra });
const CATEGORIES = [
  ['INTERN', 'Intern', true, policy({ notice_days: 7, joining_documents: ['OFFER_LETTER', 'INTERNSHIP_AGREEMENT', 'NDA', 'IT_POLICY'], leave_quotas: { CASUAL: 6, SICK: 6, EARNED: 0 } })],
  ['PERMANENT', 'Permanent employee', false, policy({ probation_days: 180, notice_days: 60, extension_allowed: false })],
  ['FULL_TIME', 'Full-time employee', false, policy({ probation_days: 90 })],
  ['PART_TIME', 'Part-time employee', false, policy({ working_hours: 4, timesheet_hours: 4, leave_quotas: { CASUAL: 6, SICK: 6, EARNED: 6 } })],
  ['CONTRACT', 'Contract employee', false, policy({ leave_quotas: { EARNED: 0 } })],
  ['CONSULTANT', 'Consultant', false, policy({ attendance_required: false, timesheet_frequency: 'weekly', leave_quotas: { CASUAL: 0, SICK: 0, EARNED: 0 }, joining_documents: ['EMPLOYMENT_AGREEMENT', 'NDA'] })],
  ['TEMPORARY', 'Temporary employee', false, policy({ notice_days: 7, leave_quotas: { CASUAL: 3, SICK: 3, EARNED: 0 } })],
];
const SHIFTS = [['GENERAL', 'General (09:30 - 18:30)', '09:30', '18:30', 60, 8, 15], ['MORNING', 'Morning (06:00 - 14:30)', '06:00', '14:30', 30, 8, 10], ['EVENING', 'Evening (14:00 - 22:30)', '14:00', '22:30', 30, 8, 10], ['FLEXIBLE', 'Flexible', null, null, 0, 8, 0]];
const LEAVE = [['CASUAL', 'Casual leave', 1, 12, 'annual', 0], ['SICK', 'Sick leave', 1, 12, 'annual', 0], ['EARNED', 'Earned leave', 1, 12, 'monthly', 0], ['COMP_OFF', 'Compensatory off', 1, 0, 'annual', 1], ['MATERNITY', 'Maternity leave', 1, null, 'annual', 1], ['PATERNITY', 'Paternity leave', 1, null, 'annual', 1], ['UNPAID', 'Unpaid leave', 0, null, 'annual', 1]];
const DEPARTMENTS = ['Engineering', 'Design', 'Quality Assurance', 'Human Resources', 'Finance', 'Sales and Marketing', 'Operations'];
const DESIGNATIONS = ['Intern', 'Software Engineer', 'Senior Software Engineer', 'Team Lead', 'Project Manager', 'QA Engineer', 'UI/UX Designer', 'HR Executive', 'Accountant', 'Consultant'];

const BOTH = { required: true, parties: ['company', 'employee'], order: 'sequential', verification: '', method: 'STANDARD', extra: [], expiry_days: 15, reminder_days: 3 };
const ONE = { ...BOTH, parties: ['employee'] };
const NONE = { ...BOTH, required: false, parties: [] };
const interns = ['INTERN'];
const staff = CATEGORIES.map((c) => c[0]).filter((c) => c !== 'INTERN');
/** [code, name, stage, categories, signing] */
const TYPES = [
  ['OFFER_LETTER', 'Offer Letter', 'entry', null, BOTH], ['APPOINTMENT_LETTER', 'Appointment Letter', 'entry', staff, BOTH], ['INTERNSHIP_AGREEMENT', 'Internship Agreement', 'entry', interns, BOTH],
  ['EMPLOYMENT_AGREEMENT', 'Employment Agreement', 'entry', staff, BOTH], ['NDA', 'Non-Disclosure Agreement', 'entry', null, BOTH], ['CONFIDENTIALITY_AGREEMENT', 'Confidentiality Agreement', 'entry', null, BOTH],
  ['COMPANY_POLICY', 'Company Policy Acknowledgement', 'entry', null, ONE], ['IT_POLICY', 'IT Policy Acknowledgement', 'entry', null, ONE], ['ASSET_AGREEMENT', 'Asset Agreement', 'entry', null, ONE],
  ['INTERNSHIP_EXTENSION_LETTER', 'Internship Extension Letter', 'change', interns, NONE], ['INTERNSHIP_EXTENSION_AGREEMENT', 'Internship Extension Agreement', 'change', interns, BOTH], ['EMPLOYMENT_EXTENSION_AGREEMENT', 'Employment Extension Agreement', 'change', staff, BOTH],
  ['SALARY_REVISION', 'Salary Revision Letter', 'change', staff, NONE], ['STIPEND_REVISION', 'Stipend Revision Letter', 'change', interns, NONE], ['DESIGNATION_CHANGE', 'Designation Change Letter', 'change', null, NONE], ['DEPARTMENT_CHANGE', 'Department Change Letter', 'change', null, NONE],
  ['PROMOTION_LETTER', 'Promotion Letter', 'change', staff, NONE], ['PROBATION_CONFIRMATION', 'Probation Confirmation Letter', 'change', staff, NONE],
  ['TERMINATION_LETTER', 'Termination Letter', 'exit', null, NONE], ['RESIGNATION_ACCEPTANCE', 'Resignation Acceptance Letter', 'exit', null, NONE], ['INTERNSHIP_CERTIFICATE', 'Internship Completion Certificate', 'exit', interns, NONE], ['EXPERIENCE_CERTIFICATE', 'Experience Certificate', 'exit', null, NONE],
  ['RELIEVING_LETTER', 'Relieving Letter', 'exit', null, NONE], ['EMPLOYMENT_COMPLETION_CERTIFICATE', 'Employment Completion Certificate', 'exit', staff, NONE], ['ASSET_HANDOVER_CERTIFICATE', 'Asset Handover Certificate', 'exit', null, NONE],
];

/** [code, title, category, condition, mandatory, body] */
const CLAUSES = [
  ['EMP-TERM', 'Position and Duties', 'Employment Terms', 'employee', 1, 'You are engaged as {{designation}} in the {{department}} department from {{joining_date}}. You will carry out the duties of this role and other reasonable duties assigned to you.'],
  ['INT-TERM', 'Internship Terms', 'Internship Terms', 'intern', 1, 'You are engaged as an intern in the {{department}} department from {{joining_date}}. The internship is a period of learning and practical work. It does not by itself create a right to permanent employment.'],
  ['FIXED-TERM', 'Duration', 'Employment Terms', 'fixed_term', 1, 'This engagement ends on {{end_date}} unless it is extended in writing or ended earlier under these terms.'],
  ['PROBATION', 'Probation', 'Employment Terms', 'probation', 1, 'You will be on probation until {{probation_end_date}}. Your engagement is confirmed by a written confirmation.'],
  ['SAL-PAY', 'Salary', 'Salary', 'salary', 1, 'You will be paid a salary of **{{salary_amount}} {{payment_frequency}}**, subject to deductions required by law and to unpaid absence.'],
  ['STP-PAY', 'Stipend', 'Stipend', 'stipend', 1, 'You will be paid a stipend of **{{stipend_amount}} {{payment_frequency}}**, subject to attendance and to deductions required by law.'],
  ['NO-PAY', 'No Remuneration', 'Stipend', 'unpaid', 1, 'This engagement carries no salary, stipend or other remuneration. Approved expenses incurred for company work may be reimbursed.'],
  ['WORK-HOURS', 'Working Hours', 'Working Hours', 'always', 1, 'Your normal working time is {{working_hours}}. You must follow the attendance and timesheet procedures of the company.'],
  ['LEAVE', 'Leave', 'Leave', 'always', 1, 'Leave is granted under the leave policy of the company. Request leave in advance except in an emergency. Absence without approval may be treated as unpaid.'],
  ['CONFIDENTIALITY', 'Confidentiality', 'Confidentiality', 'always', 1, 'You must keep confidential all non-public information about the company, its clients, products, source code and people, during and after your engagement, and use it only for your work.'],
  ['IP', 'Intellectual Property', 'Intellectual Property', 'always', 1, 'Work you create in the course of your engagement belongs to {{company_name}}. You will sign any documents reasonably needed to record this ownership.'],
  ['NDA-DETAIL', 'Non-Disclosure Obligations', 'Confidentiality', 'nda', 0, 'You must not copy, publish or pass on confidential information without written permission, and must return or delete it when asked or when your engagement ends.'],
  ['ASSET', 'Company Assets', 'Asset Management', 'assets', 0, 'Equipment and accounts given to you remain company property. Use them for work, keep them safe, report loss or damage immediately, and return them when asked or on your last working day.'],
  ['POLICY', 'Company Policies', 'Company Policies', 'always', 1, 'You must follow the policies of the company, including those on conduct, information security and prevention of harassment, as updated from time to time.'],
  ['TERMINATION', 'Ending the Engagement', 'Termination', 'always', 1, 'Either party may end this engagement by written notice as set out in company policy. The company may end it without notice for serious misconduct, following due process. All dues are settled after clearance.'],
  ['EXTENSION', 'Extension', 'Extension', 'extension', 1, 'The engagement is extended from {{effective_date}} to {{new_end_date}}. All other terms stay the same except as stated in this document.'],
];
const ALL = CLAUSES.map((c) => c[0]).filter((c) => !['NDA-DETAIL', 'EXTENSION'].includes(c));
const SIGN = '\n\n[[signature:company]] [[signature:employee]]';
const ISSUED = '\n\nFor **{{company_name}}**\n\n{{signatory_name}}\n{{signatory_designation}}';
const TO = 'Date: {{today}}\n\n{{employee_name}} ({{employee_id}})\n{{designation}}, {{department}}\n\nDear {{employee_name}},\n\n';
const PAY = '{{#if salary}}Your salary is **{{salary_amount}} {{payment_frequency}}**.{{/if}}{{#if stipend}}Your stipend is **{{stipend_amount}} {{payment_frequency}}**.{{/if}}{{#if unpaid}}The engagement is unpaid.{{/if}}';
/** [type code, body, clause codes, required fields] */
const TEMPLATES = [
  ['OFFER_LETTER', `# OFFER LETTER\n\n${TO}We are pleased to offer you {{#if intern}}an internship{{/if}}{{#if employee}}the position of **{{designation}}**{{/if}} in the {{department}} department of {{company_name}}, starting on **{{joining_date}}**{{#if fixed_term}} and ending on **{{end_date}}**{{/if}}.\n\n${PAY}\n\n{{#if intern}}This offer is subject to the Internship Agreement.{{/if}}{{#if employee}}This offer is subject to the Employment Agreement.{{/if}} Please sign below to accept.${SIGN}`, [], ['signatory_name']],
  ['APPOINTMENT_LETTER', `# APPOINTMENT LETTER\n\n${TO}We confirm your appointment as **{{designation}}** in the {{department}} department with effect from **{{joining_date}}**.\n\n${PAY}\n\n{{clauses}}${SIGN}`, ['PROBATION', 'WORK-HOURS', 'LEAVE', 'POLICY', 'TERMINATION'], ['signatory_name']],
  ['INTERNSHIP_AGREEMENT', `# INTERNSHIP AGREEMENT\n\nThis agreement is made on {{today}} between **{{company_name}}** ("the company") and **{{employee_name}}** ({{employee_id}}).\n\n{{clauses}}\n\nBoth parties accept these terms.${SIGN}`, ALL, ['signatory_name', 'working_hours']],
  ['EMPLOYMENT_AGREEMENT', `# EMPLOYMENT AGREEMENT\n\nThis agreement is made on {{today}} between **{{company_name}}** ("the company") and **{{employee_name}}** ({{employee_id}}).\n\n{{clauses}}\n\nBoth parties accept these terms.${SIGN}`, ALL, ['signatory_name', 'working_hours']],
  ['NDA', `# NON-DISCLOSURE AGREEMENT\n\nThis agreement is made on {{today}} between **{{company_name}}** and **{{employee_name}}** ({{employee_id}}).\n\n## 1. Confidential information\nConfidential information means all non-public information about the company, its clients, products, source code, finances and people, in any form.\n\n## 2. Obligations\n- Use confidential information only for company work.\n- Do not copy, publish or share it without written permission.\n- Report any loss or unauthorised disclosure immediately.\n- Return or delete it when asked, or when the engagement ends.\n\n## 3. Exceptions\nThis does not cover information that is public through no fault of yours, or that the law requires you to disclose.\n\n## 4. Duration\nThese obligations continue after the engagement ends.${SIGN}`, [], ['signatory_name']],
  ['CONFIDENTIALITY_AGREEMENT', `# CONFIDENTIALITY AGREEMENT\n\nThis agreement is made on {{today}} between **{{company_name}}** and **{{employee_name}}** ({{employee_id}}).\n\n{{clauses}}${SIGN}`, ['CONFIDENTIALITY', 'IP'], ['signatory_name']],
  ['COMPANY_POLICY', '# COMPANY POLICY ACKNOWLEDGEMENT\n\nI, **{{employee_name}}** ({{employee_id}}), confirm that I have been given access to the policies of {{company_name}}, have read them, and will follow them.\n\nDate: {{today}}\n\n[[signature:employee]]', [], []],
  ['IT_POLICY', '# IT POLICY ACKNOWLEDGEMENT\n\nI, **{{employee_name}}** ({{employee_id}}), agree to:\n\n- Use company systems for work and keep my passwords private.\n- Lock devices when unattended and report security incidents at once.\n- Install only approved software.\n- Not copy company or client data to personal accounts or devices.\n\nDate: {{today}}\n\n[[signature:employee]]', [], []],
  ['ASSET_AGREEMENT', '# ASSET AGREEMENT\n\nI, **{{employee_name}}** ({{employee_id}}), have received these assets from {{company_name}}:\n\n**{{asset_list}}**\n\nI will use them for work, keep them safe, report loss or damage immediately, and return them when asked or on my last working day.\n\nDate: {{today}}\n\n[[signature:employee]]', [], ['asset_list']],
  ['INTERNSHIP_EXTENSION_LETTER', `# INTERNSHIP EXTENSION LETTER\n\n${TO}Your internship, due to end on {{previous_end_date}}, is extended to **{{new_end_date}}** with effect from {{effective_date}}.\n\n${PAY}\n\nAll other terms stay the same.${ISSUED}`, [], ['new_end_date', 'effective_date', 'signatory_name']],
  ...['INTERNSHIP', 'EMPLOYMENT'].map((k) => [`${k}_EXTENSION_AGREEMENT`, `# ${k} EXTENSION AGREEMENT\n\nThis agreement is made on {{today}} between **{{company_name}}** and **{{employee_name}}** ({{employee_id}}).\n\nThe engagement due to end on {{previous_end_date}} is extended to **{{new_end_date}}**.\n\n${PAY}\n\n{{clauses}}${SIGN}`, ['EXTENSION', 'CONFIDENTIALITY'], ['new_end_date', 'effective_date', 'signatory_name']]),
  ['SALARY_REVISION', `# SALARY REVISION\n\n${TO}Your salary is revised to **{{salary_amount}} {{payment_frequency}}** with effect from **{{effective_date}}**. All other terms stay the same.${ISSUED}`, [], ['effective_date', 'salary_amount', 'signatory_name']],
  ['STIPEND_REVISION', `# STIPEND REVISION\n\n${TO}Your stipend is revised to **{{stipend_amount}} {{payment_frequency}}** with effect from **{{effective_date}}**. All other terms stay the same.${ISSUED}`, [], ['effective_date', 'stipend_amount', 'signatory_name']],
  ['DESIGNATION_CHANGE', `# CHANGE OF DESIGNATION\n\n${TO}Your designation changes to **{{new_designation}}** with effect from **{{effective_date}}**. All other terms stay the same.${ISSUED}`, [], ['effective_date', 'signatory_name']],
  ['DEPARTMENT_CHANGE', `# CHANGE OF DEPARTMENT\n\n${TO}You are transferred to the **{{new_department}}** department with effect from **{{effective_date}}**. All other terms stay the same.${ISSUED}`, [], ['effective_date', 'signatory_name']],
  ['PROMOTION_LETTER', `# PROMOTION LETTER\n\n${TO}In recognition of your work, you are promoted to **{{new_designation}}** with effect from **{{effective_date}}**.\n\n${PAY}\n\nCongratulations.${ISSUED}`, [], ['effective_date', 'signatory_name']],
  ['PROBATION_CONFIRMATION', `# CONFIRMATION OF EMPLOYMENT\n\n${TO}You have completed your probation. Your employment is confirmed with effect from **{{effective_date}}**.${ISSUED}`, [], ['effective_date', 'signatory_name']],
  ['TERMINATION_LETTER', `# TERMINATION OF ENGAGEMENT\n\n${TO}Your engagement with {{company_name}} will end on **{{last_working_date}}**.\n\n{{notes}}\n\nPlease return all company property and complete the clearance steps. Your final dues will be settled after clearance.${ISSUED}`, [], ['last_working_date', 'notes', 'signatory_name']],
  ['RESIGNATION_ACCEPTANCE', `# ACCEPTANCE OF RESIGNATION\n\n${TO}We accept your resignation. Your last working date is **{{last_working_date}}**. Please hand over your work and return all company property by then.\n\nWe wish you well.${ISSUED}`, [], ['last_working_date', 'signatory_name']],
  ['INTERNSHIP_CERTIFICATE', `# INTERNSHIP COMPLETION CERTIFICATE\n\nDate: {{today}}\n\nThis is to certify that **{{employee_name}}** ({{employee_id}}) completed an internship with **{{company_name}}** in the {{department}} department from **{{joining_date}}** to **{{last_working_date}}**.\n\nWe wish {{employee_name}} success in the future.${ISSUED}`, [], ['last_working_date', 'signatory_name']],
  ['EXPERIENCE_CERTIFICATE', `# EXPERIENCE CERTIFICATE\n\nDate: {{today}}\n\nThis is to certify that **{{employee_name}}** ({{employee_id}}) worked with **{{company_name}}** as {{designation}} in the {{department}} department from **{{joining_date}}** to **{{last_working_date}}**.${ISSUED}`, [], ['last_working_date', 'signatory_name']],
  ['RELIEVING_LETTER', `# RELIEVING LETTER\n\n${TO}You are relieved from your duties at {{company_name}} at the close of work on **{{last_working_date}}**. We thank you for your contribution.${ISSUED}`, [], ['last_working_date', 'signatory_name']],
  ['EMPLOYMENT_COMPLETION_CERTIFICATE', `# EMPLOYMENT COMPLETION CERTIFICATE\n\nDate: {{today}}\n\nThis is to certify that **{{employee_name}}** ({{employee_id}}) completed the agreed term of engagement with **{{company_name}}** as {{designation}}, from **{{joining_date}}** to **{{last_working_date}}**.${ISSUED}`, [], ['last_working_date', 'signatory_name']],
  ['ASSET_HANDOVER_CERTIFICATE', `# ASSET HANDOVER CERTIFICATE\n\nDate: {{today}}\n\nThis is to certify that **{{employee_name}}** ({{employee_id}}) has returned the company assets listed here:\n\n{{notes}}${ISSUED}`, [], ['notes', 'signatory_name']],
];

const t = (key, name, subject, body, placeholders = []) => ({ key, name, subject, body, placeholders: ['app_name', ...placeholders] });
const file = (key, name, body) => t(key, name, '{{document_name}}', `Hello {{name}},\n\n${body}\n\n{{company_name}}`, ['name', 'document_name', 'company_name']);
const event = (key, name, extra = []) => t(key, name, '{{title}}', 'Hello {{name}},\n\n{{message}}', ['name', 'title', 'message', ...extra]);
export const EMAIL_TEMPLATES = [
  t('otp', 'Sign-in code (OTP)', 'Your {{app_name}} sign-in code', 'Hello {{name}},\n\nYour sign-in code is {{code}}. It works for {{minutes}} minutes.\n\nIf you did not ask for it, ignore this email. Never share this code.', ['name', 'code', 'minutes']),
  t('account_invitation', 'Account invitation', 'Welcome to {{company_name}}', 'Hello {{name}},\n\nYour {{app_name}} account is ready.\n\nEmployee ID: {{employee_id}}\nDesignation: {{designation}}\nJoining date: {{joining_date}}\n\nSign in with this email address; we will email you a code. Please complete your profile.', ['name', 'company_name', 'employee_id', 'designation', 'joining_date']),
  file('offer_letter', 'Offer letter', 'Please find your offer letter attached.'), file('agreement', 'Agreement', 'Please find your agreement attached.'),
  t('signing_request', 'Document signing', 'Please sign "{{document_name}}"', 'Hello {{recipient_name}},\n\n{{sender_name}} has asked you to sign "{{document_name}}".\n\n{{details}}\n\n{{instructions}}', ['recipient_name', 'sender_name', 'document_name', 'details', 'instructions']),
  t('signing_reminder', 'Document signing reminder', 'Reminder: please sign "{{document_name}}"', 'Hello {{recipient_name}},\n\nThis is a reminder that {{sender_name}} is waiting for your signature on "{{document_name}}".\n\n{{details}}\n\n{{instructions}}', ['recipient_name', 'sender_name', 'document_name', 'details', 'instructions']),
  t('document_completed', 'Document completion', '{{document_name}} is complete', 'Hello {{name}},\n\n{{document_name}} is complete. Your copy is available in {{app_name}}.', ['name', 'document_name']),
  event('timesheet_reminder', 'Timesheet reminder'), event('attendance_notification', 'Attendance notification'), event('approval_request', 'Approval request'), event('reminder', 'General reminder'),
  event('leave_decision', 'Leave approval or rejection', ['status', 'start_date', 'end_date', 'note']), event('payroll_notification', 'Payroll notification', ['month']),
  t('extension', 'Extension', 'Extension of your engagement', 'Hello {{name}},\n\nThis is about {{document_name}}. The latest details are in {{app_name}}.', ['name', 'document_name', 'new_end_date']),
  t('termination', 'Termination or exit', 'Your last working date', 'Hello {{name}},\n\nYour last working date is {{last_working_date}}. Please complete the clearance steps with HR.', ['name', 'last_working_date']),
  file('internship_completion', 'Internship completion', 'Congratulations on completing your internship. Your certificate is attached.'), file('experience_certificate', 'Experience certificate', 'Your experience certificate is attached.'), file('relieving_letter', 'Relieving letter', 'Your relieving letter is attached.'),
  event('announcement', 'Announcement'),
];

export async function seedDefaults() {
  await withTransaction(async (conn) => {
    const add = (table, columns, rows) => (rows.length ? query(`INSERT IGNORE INTO ${table} (${columns}) VALUES ?`, [rows], conn) : null);
    // Library content is added on first use only: anything HR archived or rewrote stays as it is.
    const code = (name) => name.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
    await add('employment_categories', 'code, name, is_intern, policies', CATEGORIES.map(([c, n, i, p]) => [c, n, i ? 1 : 0, J(p)]));
    await add('shifts', 'code, name, start_time, end_time, break_minutes, required_hours, grace_minutes, work_days', SHIFTS.map((s) => [...s, J(DAYS)]));
    await add('leave_types', 'code, name, is_paid, annual_quota, accrual, needs_hr', LEAVE);
    await add('departments', 'code, name', DEPARTMENTS.map((n) => [code(n), n]));
    await add('designations', 'code, name', DESIGNATIONS.map((n) => [code(n), n]));
    await add('branches', 'code, name', [['HEAD_OFFICE', 'Head office'], ['REMOTE', 'Remote']]);
    await add('email_templates', 'template_key, name, subject, body', EMAIL_TEMPLATES.map((e) => [e.key, e.name, e.subject, e.body]));
    const ids = async (table) => Object.fromEntries((await query(`SELECT id, code FROM ${table}`, [], conn)).map((r) => [r.code, Number(r.id)]));
    const categories = await ids('employment_categories');
    await add('document_types', 'code, name, stage, category_ids, signing', TYPES.map(([c, n, s, cats, sign]) => [c, n, s, cats && J(cats.map((x) => categories[x])), J(sign)]));
    await add('document_clauses', 'code, title, category, condition_key, is_mandatory, body', CLAUSES);
    const [types, clauses] = [await ids('document_types'), await ids('document_clauses')];
    await add('document_templates', 'code, name, type_id, body, clause_ids, required_fields', TEMPLATES.map(([type, body, used, required]) => [`${type}_STANDARD`, `${TYPES.find((x) => x[0] === type)[1]} (standard)`, types[type], body, J(used.map((c) => clauses[c])), J(required)]));
    await query(`INSERT IGNORE INTO document_clause_versions (clause_id, version, content)
      SELECT id, 1, JSON_OBJECT('title', title, 'category', category, 'body', body, 'is_mandatory', is_mandatory, 'condition_key', condition_key) FROM document_clauses WHERE version = 1`, [], conn);
    await query(`INSERT IGNORE INTO document_template_versions (template_id, version, content)
      SELECT id, 1, JSON_OBJECT('name', name, 'type_id', type_id, 'body', body, 'clause_ids', clause_ids, 'required_fields', required_fields) FROM document_templates WHERE version = 1`, [], conn);
  });
}
