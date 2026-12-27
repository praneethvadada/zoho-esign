/**
 * TRIVON PEOPLE: the employee lifecycle around the existing signing engine.
 * Documents, recipients, signature fields and Zoho tables are unchanged;
 * generated_documents links an HR document to its signing record.
 */
const table = (name, body) => `CREATE TABLE ${name} (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    ${body.trim()},
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;
const ref = (column, target, onDelete = 'RESTRICT') => `FOREIGN KEY (${column}) REFERENCES ${target} (id) ON DELETE ${onDelete}`;
const ID = 'BIGINT UNSIGNED';

const TABLES = {
  // --- Identity ---------------------------------------------------------
  user_sessions: `
    sid CHAR(64) NOT NULL UNIQUE COMMENT 'SHA-256 of the session id in the cookie',
    user_id ${ID} NOT NULL, ip_address VARCHAR(45) NULL, user_agent VARCHAR(255) NULL,
    expires_at DATETIME NOT NULL, revoked_at DATETIME NULL,
    KEY idx_sessions_user (user_id), ${ref('user_id', 'users', 'CASCADE')}`,
  otp_verifications: `
    user_id ${ID} NOT NULL, code_hash CHAR(64) NOT NULL, attempts INT NOT NULL DEFAULT 0,
    expires_at DATETIME NOT NULL, consumed_at DATETIME NULL, ip_address VARCHAR(45) NULL,
    KEY idx_otp_user (user_id, created_at), ${ref('user_id', 'users', 'CASCADE')}`,

  // --- Configuration and audit -------------------------------------------
  system_settings: `setting_key VARCHAR(80) NOT NULL UNIQUE, value JSON NOT NULL, updated_by ${ID} NULL`,
  feature_settings: `
    feature_key VARCHAR(60) NOT NULL UNIQUE, enabled TINYINT(1) NOT NULL DEFAULT 1,
    category_ids JSON NULL COMMENT 'Eligible employment categories; NULL = all',
    employee_overrides JSON NULL COMMENT '{employeeId: true|false}', updated_by ${ID} NULL`,
  audit_logs: `
    user_id ${ID} NULL, user_name VARCHAR(150) NULL, action VARCHAR(80) NOT NULL,
    entity_type VARCHAR(60) NOT NULL, entity_id ${ID} NULL, employee_id ${ID} NULL,
    old_value JSON NULL, new_value JSON NULL, reason VARCHAR(1000) NULL, ip_address VARCHAR(45) NULL,
    KEY idx_audit_entity (entity_type, entity_id), KEY idx_audit_employee (employee_id, id), KEY idx_audit_time (created_at)`,
  files: `
    storage_key VARCHAR(512) NOT NULL, file_name VARCHAR(255) NOT NULL, mime_type VARCHAR(120) NOT NULL,
    size INT UNSIGNED NOT NULL, sha256 CHAR(64) NOT NULL, purpose VARCHAR(40) NOT NULL,
    employee_id ${ID} NULL COMMENT 'Person the file belongs to', uploaded_by ${ID} NULL,
    KEY idx_files_employee (employee_id)`,
  reminder_logs: `dedupe_key VARCHAR(191) NOT NULL UNIQUE`,

  // --- Organisation -------------------------------------------------------
  branches: `code VARCHAR(40) NOT NULL UNIQUE, name VARCHAR(150) NOT NULL, address VARCHAR(500) NULL, is_archived TINYINT(1) NOT NULL DEFAULT 0`,
  departments: `code VARCHAR(40) NOT NULL UNIQUE, name VARCHAR(150) NOT NULL, description VARCHAR(500) NULL,
    head_employee_id ${ID} NULL, is_archived TINYINT(1) NOT NULL DEFAULT 0`,
  designations: `code VARCHAR(40) NOT NULL UNIQUE, name VARCHAR(150) NOT NULL, description VARCHAR(500) NULL, is_archived TINYINT(1) NOT NULL DEFAULT 0`,
  employment_categories: `code VARCHAR(40) NOT NULL UNIQUE, name VARCHAR(150) NOT NULL,
    is_intern TINYINT(1) NOT NULL DEFAULT 0, policies JSON NOT NULL, is_archived TINYINT(1) NOT NULL DEFAULT 0`,
  shifts: `code VARCHAR(40) NOT NULL UNIQUE, name VARCHAR(150) NOT NULL, start_time TIME NULL, end_time TIME NULL,
    break_minutes INT NOT NULL DEFAULT 0, required_hours DECIMAL(4,2) NOT NULL DEFAULT 8, grace_minutes INT NOT NULL DEFAULT 0,
    work_days JSON NOT NULL COMMENT 'ISO weekdays, 1 = Monday', effective_date DATE NULL, is_archived TINYINT(1) NOT NULL DEFAULT 0`,
  holidays: `holiday_date DATE NOT NULL, name VARCHAR(150) NOT NULL, branch_id ${ID} NULL, is_archived TINYINT(1) NOT NULL DEFAULT 0,
    UNIQUE KEY uq_holiday (holiday_date, name), ${ref('branch_id', 'branches')}`,
  leave_types: `code VARCHAR(40) NOT NULL UNIQUE, name VARCHAR(150) NOT NULL, is_paid TINYINT(1) NOT NULL DEFAULT 1,
    annual_quota DECIMAL(5,1) NULL COMMENT 'NULL = no balance is tracked', accrual ENUM('annual','monthly') NOT NULL DEFAULT 'annual',
    needs_hr TINYINT(1) NOT NULL DEFAULT 0, is_archived TINYINT(1) NOT NULL DEFAULT 0`,

  // --- Employees ----------------------------------------------------------
  employees: `
    employee_code VARCHAR(40) NOT NULL UNIQUE, user_id ${ID} NULL UNIQUE,
    full_name VARCHAR(150) NOT NULL, email VARCHAR(255) NOT NULL UNIQUE, phone VARCHAR(20) NOT NULL,
    date_of_birth DATE NULL, gender VARCHAR(30) NULL, address VARCHAR(1000) NULL, photo_file_id ${ID} NULL, additional_info TEXT NULL,
    category_id ${ID} NOT NULL, department_id ${ID} NOT NULL, designation_id ${ID} NOT NULL, branch_id ${ID} NULL,
    work_days JSON NULL COMMENT 'Overrides the shift when set', working_hours DECIMAL(4,2) NULL,
    joining_date DATE NOT NULL, end_date DATE NULL, original_end_date DATE NULL,
    probation_end_date DATE NULL, probation_confirmed_on DATE NULL,
    status ENUM('pre_joining','active','on_notice','exited') NOT NULL DEFAULT 'pre_joining',
    onboarding_mode ENUM('esign','manual') NOT NULL DEFAULT 'esign', onboarding_completed_at DATETIME NULL,
    profile_completed_at DATETIME NULL, exit_date DATE NULL, archived_at DATETIME NULL,
    bank_encrypted TEXT NULL, pan_encrypted TEXT NULL, policy_overrides JSON NULL, created_by ${ID} NULL,
    KEY idx_employees_status (status), ${ref('user_id', 'users')}, ${ref('category_id', 'employment_categories')},
    ${ref('department_id', 'departments')}, ${ref('designation_id', 'designations')}, ${ref('branch_id', 'branches')}`,
  reporting_assignments: `
    employee_id ${ID} NOT NULL, supervisor_id ${ID} NOT NULL, kind ENUM('manager','team_lead') NOT NULL,
    start_date DATE NOT NULL, end_date DATE NULL,
    KEY idx_reporting_supervisor (supervisor_id, end_date), KEY idx_reporting_employee (employee_id, end_date),
    ${ref('employee_id', 'employees', 'CASCADE')}, ${ref('supervisor_id', 'employees')}`,
  employment_records: `
    employee_id ${ID} NOT NULL, kind VARCHAR(40) NOT NULL COMMENT 'joining, transfer, extension, exit…', effective_from DATE NOT NULL,
    terms JSON NOT NULL COMMENT 'Terms in force from this date, with names as they were', reason VARCHAR(1000) NULL, created_by ${ID} NULL,
    KEY idx_employment_employee (employee_id, effective_from), ${ref('employee_id', 'employees', 'CASCADE')}`,
  employee_emergency_contacts: `employee_id ${ID} NOT NULL, name VARCHAR(150) NOT NULL, relationship VARCHAR(80) NULL, phone VARCHAR(20) NOT NULL,
    ${ref('employee_id', 'employees', 'CASCADE')}`,
  employee_education: `employee_id ${ID} NOT NULL, qualification VARCHAR(150) NOT NULL, institution VARCHAR(200) NOT NULL, year_completed INT NULL, grade VARCHAR(40) NULL,
    ${ref('employee_id', 'employees', 'CASCADE')}`,
  employee_skills: `employee_id ${ID} NOT NULL, name VARCHAR(120) NOT NULL, level VARCHAR(40) NULL, ${ref('employee_id', 'employees', 'CASCADE')}`,
  onboarding_tasks: `employee_id ${ID} NOT NULL, title VARCHAR(200) NOT NULL, done_at DATETIME NULL, done_by ${ID} NULL,
    ${ref('employee_id', 'employees', 'CASCADE')}`,

  // --- Approvals (leave, expenses, extensions, payroll) --------------------
  approval_requests: `
    entity_type VARCHAR(40) NOT NULL, entity_id ${ID} NOT NULL, employee_id ${ID} NULL,
    steps JSON NOT NULL COMMENT 'e.g. ["manager","hr"]', step_index INT NOT NULL DEFAULT 0,
    status ENUM('pending','approved','rejected','cancelled') NOT NULL DEFAULT 'pending',
    history JSON NOT NULL, UNIQUE KEY uq_approval (entity_type, entity_id), KEY idx_approval_status (status)`,

  // --- Attendance, shifts, timesheets, leave -------------------------------
  shift_assignments: `employee_id ${ID} NOT NULL, shift_id ${ID} NOT NULL, start_date DATE NOT NULL, end_date DATE NULL,
    is_temporary TINYINT(1) NOT NULL DEFAULT 0, KEY idx_shift_employee (employee_id, start_date),
    ${ref('employee_id', 'employees', 'CASCADE')}, ${ref('shift_id', 'shifts')}`,
  leave_balances: `employee_id ${ID} NOT NULL, leave_type_id ${ID} NOT NULL, year INT NOT NULL,
    adjustment DECIMAL(5,1) NOT NULL DEFAULT 0, quota_override DECIMAL(5,1) NULL,
    UNIQUE KEY uq_balance (employee_id, leave_type_id, year), ${ref('employee_id', 'employees', 'CASCADE')}, ${ref('leave_type_id', 'leave_types')}`,
  leave_requests: `
    employee_id ${ID} NOT NULL, leave_type_id ${ID} NOT NULL, start_date DATE NOT NULL, end_date DATE NOT NULL,
    is_half_day TINYINT(1) NOT NULL DEFAULT 0, days DECIMAL(5,1) NOT NULL, reason VARCHAR(1000) NULL,
    status ENUM('pending','approved','rejected','cancelled') NOT NULL DEFAULT 'pending', decision_note VARCHAR(1000) NULL,
    KEY idx_leave_employee (employee_id, start_date), KEY idx_leave_status (status),
    ${ref('employee_id', 'employees')}, ${ref('leave_type_id', 'leave_types')}`,
  attendance_records: `
    employee_id ${ID} NOT NULL, work_date DATE NOT NULL,
    status ENUM('present','absent','half_day','leave','wfh','holiday','weekly_off','comp_off') NULL COMMENT 'NULL: checked in, not yet marked',
    remarks VARCHAR(500) NULL, check_in DATETIME NULL, check_out DATETIME NULL, leave_request_id ${ID} NULL,
    marked_by ${ID} NULL, source ENUM('manager','hr','self','leave','regularisation') NOT NULL,
    UNIQUE KEY uq_attendance (employee_id, work_date), KEY idx_attendance_date (work_date),
    ${ref('employee_id', 'employees')}, ${ref('leave_request_id', 'leave_requests')}`,
  attendance_corrections: `
    employee_id ${ID} NOT NULL, work_date DATE NOT NULL, requested_status VARCHAR(20) NOT NULL, reason VARCHAR(1000) NOT NULL,
    status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending', decided_by ${ID} NULL, decision_note VARCHAR(1000) NULL,
    KEY idx_correction_status (status), ${ref('employee_id', 'employees')}`,
  attendance_locks: `month CHAR(7) NOT NULL UNIQUE, locked_by ${ID} NULL`,
  timesheets: `
    employee_id ${ID} NOT NULL, period_start DATE NOT NULL, period_end DATE NOT NULL,
    status ENUM('draft','submitted','approved','rejected','correction') NOT NULL DEFAULT 'draft',
    total_hours DECIMAL(6,2) NOT NULL DEFAULT 0, submitted_at DATETIME NULL, reviewed_by ${ID} NULL, reviewed_at DATETIME NULL, review_note VARCHAR(1000) NULL,
    final_outcome ENUM('accepted','excused','unpaid') NULL COMMENT 'HR decision before payroll', finalised_by ${ID} NULL, finalised_at DATETIME NULL,
    UNIQUE KEY uq_timesheet (employee_id, period_start), KEY idx_timesheet_status (status), ${ref('employee_id', 'employees')}`,
  timesheet_entries: `
    timesheet_id ${ID} NOT NULL, work_date DATE NOT NULL, project VARCHAR(150) NULL, task_title VARCHAR(200) NOT NULL,
    description TEXT NULL, work_completed TEXT NULL, hours DECIMAL(4,2) NOT NULL, start_time TIME NULL, end_time TIME NULL,
    work_status VARCHAR(40) NOT NULL DEFAULT 'completed', remarks VARCHAR(500) NULL, file_id ${ID} NULL,
    ${ref('timesheet_id', 'timesheets', 'CASCADE')}, ${ref('file_id', 'files')}`,

  // --- Compensation and payroll --------------------------------------------
  compensation_records: `
    employee_id ${ID} NOT NULL, is_applicable TINYINT(1) NOT NULL, comp_type ENUM('salary','stipend') NOT NULL,
    amount DECIMAL(12,2) NOT NULL DEFAULT 0, frequency ENUM('monthly','weekly','daily','hourly','one_time') NOT NULL DEFAULT 'monthly',
    effective_from DATE NOT NULL, effective_to DATE NULL,
    attendance_based TINYINT(1) NOT NULL DEFAULT 1, timesheet_based TINYINT(1) NOT NULL DEFAULT 0, unpaid_leave_deduction TINYINT(1) NOT NULL DEFAULT 1,
    overtime_rate DECIMAL(10,2) NULL COMMENT 'Per hour; NULL = not applicable',
    allowances JSON NOT NULL, deductions JSON NOT NULL, payment_method VARCHAR(60) NULL,
    status ENUM('active','hold','suspended') NOT NULL DEFAULT 'active', reason VARCHAR(1000) NULL, created_by ${ID} NULL,
    KEY idx_comp_employee (employee_id, effective_from), ${ref('employee_id', 'employees')}`,
  payroll_runs: `
    month CHAR(7) NOT NULL UNIQUE, status ENUM('draft','pending_approval','finalised') NOT NULL DEFAULT 'draft',
    finalised_by ${ID} NULL, finalised_at DATETIME NULL`,
  payroll_entries: `
    run_id ${ID} NOT NULL, employee_id ${ID} NOT NULL, snapshot JSON NOT NULL COMMENT 'Name, designation etc. as paid',
    calculation JSON NOT NULL, exceptions JSON NOT NULL, gross DECIMAL(12,2) NOT NULL, deductions DECIMAL(12,2) NOT NULL, net DECIMAL(12,2) NOT NULL,
    is_held TINYINT(1) NOT NULL DEFAULT 0, paid_on DATE NULL, payment_reference VARCHAR(150) NULL,
    UNIQUE KEY uq_payroll_entry (run_id, employee_id), ${ref('run_id', 'payroll_runs')}, ${ref('employee_id', 'employees')}`,
  payroll_adjustments: `
    employee_id ${ID} NOT NULL, month CHAR(7) NOT NULL, label VARCHAR(150) NOT NULL, amount DECIMAL(12,2) NOT NULL COMMENT 'Negative = deduction',
    reason VARCHAR(1000) NOT NULL, created_by ${ID} NULL, KEY idx_adjust_month (month), ${ref('employee_id', 'employees')}`,
  expense_claims: `
    employee_id ${ID} NOT NULL, category VARCHAR(80) NOT NULL, expense_date DATE NOT NULL, amount DECIMAL(12,2) NOT NULL, description VARCHAR(1000) NOT NULL,
    file_id ${ID} NULL, status ENUM('pending','approved','rejected','cancelled','paid') NOT NULL DEFAULT 'pending', decision_note VARCHAR(1000) NULL,
    payroll_run_id ${ID} NULL, paid_on DATE NULL, payment_reference VARCHAR(150) NULL,
    KEY idx_claim_status (status), ${ref('employee_id', 'employees')}, ${ref('file_id', 'files')}, ${ref('payroll_run_id', 'payroll_runs')}`,

  // --- Document automation --------------------------------------------------
  document_types: `code VARCHAR(60) NOT NULL UNIQUE, name VARCHAR(150) NOT NULL, stage ENUM('entry','change','exit') NOT NULL,
    category_ids JSON NULL COMMENT 'NULL = every category', signing JSON NOT NULL COMMENT 'Default signing rules', is_archived TINYINT(1) NOT NULL DEFAULT 0`,
  document_clauses: `code VARCHAR(60) NOT NULL UNIQUE, title VARCHAR(200) NOT NULL, category VARCHAR(80) NOT NULL, body TEXT NOT NULL,
    is_mandatory TINYINT(1) NOT NULL DEFAULT 1, condition_key VARCHAR(40) NOT NULL DEFAULT 'always', version INT NOT NULL DEFAULT 1, is_archived TINYINT(1) NOT NULL DEFAULT 0`,
  document_clause_versions: `clause_id ${ID} NOT NULL, version INT NOT NULL, content JSON NOT NULL, created_by ${ID} NULL,
    UNIQUE KEY uq_clause_version (clause_id, version), ${ref('clause_id', 'document_clauses', 'CASCADE')}`,
  document_templates: `code VARCHAR(80) NOT NULL UNIQUE, name VARCHAR(200) NOT NULL, type_id ${ID} NOT NULL,
    category_ids JSON NULL, format ENUM('text','pdf') NOT NULL DEFAULT 'text', body MEDIUMTEXT NULL, file_id ${ID} NULL,
    clause_ids JSON NOT NULL COMMENT 'Clause ids in order', required_fields JSON NOT NULL, validity_days INT NULL,
    version INT NOT NULL DEFAULT 1, is_archived TINYINT(1) NOT NULL DEFAULT 0, ${ref('type_id', 'document_types')}, ${ref('file_id', 'files')}`,
  document_template_versions: `template_id ${ID} NOT NULL, version INT NOT NULL, content JSON NOT NULL, created_by ${ID} NULL,
    UNIQUE KEY uq_template_version (template_id, version), ${ref('template_id', 'document_templates', 'CASCADE')}`,
  generated_documents: `
    employee_id ${ID} NOT NULL, type_id ${ID} NOT NULL, template_id ${ID} NULL, template_version INT NULL,
    title VARCHAR(255) NOT NULL, body MEDIUMTEXT NULL, field_values JSON NOT NULL COMMENT 'Values used, frozen at generation', clause_versions JSON NOT NULL,
    signing JSON NOT NULL, status ENUM('draft','approved','signing','final','void') NOT NULL DEFAULT 'draft',
    pdf_file_id ${ID} NULL, manual_file_id ${ID} NULL COMMENT 'Manually signed copy', document_id ${ID} NULL COMMENT 'Record in the signing engine',
    root_id ${ID} NULL, version INT NOT NULL DEFAULT 1, expires_on DATE NULL, approved_by ${ID} NULL, approved_at DATETIME NULL, finalised_at DATETIME NULL, created_by ${ID} NULL,
    KEY idx_generated_employee (employee_id), KEY idx_generated_status (status), UNIQUE KEY uq_generated_document (document_id),
    ${ref('employee_id', 'employees')}, ${ref('type_id', 'document_types')}, ${ref('template_id', 'document_templates')},
    ${ref('pdf_file_id', 'files')}, ${ref('manual_file_id', 'files')}, ${ref('document_id', 'documents')}`,
  generated_document_versions: `generated_id ${ID} NOT NULL, body MEDIUMTEXT NULL, pdf_file_id ${ID} NULL, note VARCHAR(255) NULL, created_by ${ID} NULL,
    ${ref('generated_id', 'generated_documents', 'CASCADE')}, ${ref('pdf_file_id', 'files')}`,

  // --- Extensions and exits --------------------------------------------------
  employment_extensions: `
    employee_id ${ID} NOT NULL, previous_end_date DATE NULL, new_end_date DATE NOT NULL, effective_date DATE NOT NULL,
    compensation JSON NULL COMMENT 'NULL = unchanged', working_hours DECIMAL(4,2) NULL, conditions TEXT NULL, reason VARCHAR(1000) NOT NULL,
    generated_document_id ${ID} NULL, status ENUM('pending_approval','pending_document','scheduled','applied','rejected','cancelled') NOT NULL,
    applied_at DATETIME NULL, created_by ${ID} NULL, KEY idx_extension_status (status),
    ${ref('employee_id', 'employees')}, ${ref('generated_document_id', 'generated_documents')}`,
  employee_exits: `
    employee_id ${ID} NOT NULL, kind ENUM('termination','resignation','completion') NOT NULL, reason VARCHAR(80) NOT NULL,
    notice_date DATE NOT NULL, last_working_date DATE NOT NULL, scheduled_end_date DATE NULL, remarks TEXT NULL COMMENT 'Internal', file_id ${ID} NULL,
    documents JSON NOT NULL COMMENT 'Exit document type codes chosen by HR', settlement JSON NULL,
    status ENUM('requested','in_progress','completed','rejected','cancelled') NOT NULL, completed_at DATETIME NULL, access_ended_at DATETIME NULL, created_by ${ID} NULL,
    KEY idx_exit_status (status), ${ref('employee_id', 'employees')}, ${ref('file_id', 'files')}`,
  exit_clearances: `exit_id ${ID} NOT NULL, item_key VARCHAR(60) NOT NULL, title VARCHAR(200) NOT NULL, cleared_at DATETIME NULL, cleared_by ${ID} NULL, note VARCHAR(500) NULL,
    UNIQUE KEY uq_clearance (exit_id, item_key), ${ref('exit_id', 'employee_exits', 'CASCADE')}`,

  // --- Performance, training, assets ------------------------------------------
  employee_goals: `employee_id ${ID} NOT NULL, kind ENUM('goal','kpi','improvement') NOT NULL DEFAULT 'goal', title VARCHAR(200) NOT NULL, description TEXT NULL,
    target VARCHAR(200) NULL, due_date DATE NULL, progress INT NOT NULL DEFAULT 0, status ENUM('open','achieved','missed','cancelled') NOT NULL DEFAULT 'open', created_by ${ID} NULL,
    ${ref('employee_id', 'employees')}`,
  performance_reviews: `employee_id ${ID} NOT NULL, period_type ENUM('monthly','quarterly','annual') NOT NULL, period_label VARCHAR(60) NOT NULL,
    self_assessment TEXT NULL, feedback TEXT NULL, rating INT NULL, recommend_promotion TINYINT(1) NOT NULL DEFAULT 0, recommend_increment TINYINT(1) NOT NULL DEFAULT 0,
    status ENUM('self_assessment','manager_review','completed') NOT NULL DEFAULT 'self_assessment', reviewer_id ${ID} NULL, completed_at DATETIME NULL, created_by ${ID} NULL,
    UNIQUE KEY uq_review (employee_id, period_type, period_label), ${ref('employee_id', 'employees')}`,
  performance_feedback: `employee_id ${ID} NOT NULL, message TEXT NOT NULL, created_by ${ID} NULL, ${ref('employee_id', 'employees')}`,
  training_programs: `title VARCHAR(200) NOT NULL, description TEXT NULL, file_id ${ID} NULL, link VARCHAR(500) NULL,
    questions JSON NOT NULL COMMENT '[{question, options[], answer}]', pass_percent INT NOT NULL DEFAULT 60, certificate_months INT NULL COMMENT 'Certification validity; NULL = none',
    is_archived TINYINT(1) NOT NULL DEFAULT 0, ${ref('file_id', 'files')}`,
  training_assignments: `program_id ${ID} NOT NULL, employee_id ${ID} NOT NULL, due_date DATE NULL, status ENUM('assigned','completed','failed') NOT NULL DEFAULT 'assigned',
    score INT NULL, attempts INT NOT NULL DEFAULT 0, completed_at DATETIME NULL, certificate_expires_on DATE NULL, feedback VARCHAR(1000) NULL,
    UNIQUE KEY uq_training (program_id, employee_id), ${ref('program_id', 'training_programs')}, ${ref('employee_id', 'employees')}`,
  assets: `asset_tag VARCHAR(80) NOT NULL UNIQUE, name VARCHAR(200) NOT NULL, category VARCHAR(80) NOT NULL, serial_number VARCHAR(150) NULL,
    purchase_date DATE NULL, warranty_until DATE NULL, item_condition VARCHAR(60) NOT NULL DEFAULT 'Good',
    status ENUM('available','assigned','maintenance','retired') NOT NULL DEFAULT 'available', notes VARCHAR(1000) NULL`,
  asset_assignments: `asset_id ${ID} NOT NULL, employee_id ${ID} NOT NULL, assigned_on DATE NOT NULL, condition_out VARCHAR(60) NOT NULL,
    returned_on DATE NULL, condition_in VARCHAR(60) NULL, notes VARCHAR(1000) NULL, acknowledged_at DATETIME NULL, assigned_by ${ID} NULL,
    KEY idx_asset_open (asset_id, returned_on), ${ref('asset_id', 'assets')}, ${ref('employee_id', 'employees')}`,
  asset_maintenance: `asset_id ${ID} NOT NULL, performed_on DATE NOT NULL, description VARCHAR(1000) NOT NULL, cost DECIMAL(12,2) NULL, ${ref('asset_id', 'assets')}`,

  // --- Communication ------------------------------------------------------------
  email_templates: `template_key VARCHAR(60) NOT NULL UNIQUE, name VARCHAR(150) NOT NULL, subject VARCHAR(255) NOT NULL, body TEXT NOT NULL, updated_by ${ID} NULL`,
  email_logs: `recipient VARCHAR(255) NOT NULL, sender VARCHAR(255) NOT NULL, subject VARCHAR(255) NOT NULL, template_key VARCHAR(60) NULL,
    employee_id ${ID} NULL, document_id ${ID} NULL, status ENUM('accepted','failed','skipped') NOT NULL COMMENT 'accepted = by the mail server, not proof of delivery',
    failure_reason VARCHAR(500) NULL, attempts INT NOT NULL DEFAULT 1, next_retry_at DATETIME NULL, payload_encrypted MEDIUMTEXT NULL COMMENT 'Kept only while a retry is due',
    KEY idx_email_time (created_at), KEY idx_email_retry (next_retry_at)`,
  announcements: `title VARCHAR(200) NOT NULL, message TEXT NOT NULL, created_by ${ID} NULL`,
  helpdesk_tickets: `employee_id ${ID} NOT NULL, subject VARCHAR(200) NOT NULL, status ENUM('open','resolved') NOT NULL DEFAULT 'open', ${ref('employee_id', 'employees')}`,
  helpdesk_messages: `ticket_id ${ID} NOT NULL, user_id ${ID} NOT NULL, message TEXT NOT NULL, ${ref('ticket_id', 'helpdesk_tickets', 'CASCADE')}, ${ref('user_id', 'users')}`,
};

export const up = [
  `ALTER TABLE users MODIFY role ENUM('admin','hr','sender','viewer','employee') NOT NULL DEFAULT 'employee'`,
  `ALTER TABLE notifications ADD COLUMN link VARCHAR(255) NULL`,
  ...Object.entries(TABLES).map(([name, body]) => table(name, body)),
  `ALTER TABLE departments ADD CONSTRAINT fk_department_head FOREIGN KEY (head_employee_id) REFERENCES employees (id) ON DELETE SET NULL`,
];

export const down = [
  'ALTER TABLE departments DROP FOREIGN KEY fk_department_head',
  ...Object.keys(TABLES).reverse().map((name) => `DROP TABLE IF EXISTS ${name}`),
  'ALTER TABLE notifications DROP COLUMN link',
  // HR accounts have no equivalent in the old roles: switch them off instead of widening another role.
  `UPDATE users SET role = 'employee', is_active = 0 WHERE role = 'hr'`,
  `ALTER TABLE users MODIFY role ENUM('admin','sender','viewer','employee') NOT NULL DEFAULT 'sender'`,
];
