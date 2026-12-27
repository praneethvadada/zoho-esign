import { Router } from 'express';
import { z } from 'zod';
import { config } from '../../config/index.js';
import { query } from '../../db/pool.js';
import { authenticate, authorize } from '../../middleware/auth.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { audit, diff, listAudit } from '../../services/audit.service.js';
import { isEmailConfigured, sendTestEmail } from '../../services/email.service.js';
import { getSettings, saveSettings } from '../../services/settings.service.js';
import { AppError, badRequest, forbidden, notFound } from '../../utils/errors.js';
import { findRow, insert, likePattern, updateRow } from '../../utils/sql.js';
import { isHr, person, requireHr } from './access.js';
import { FEATURES, loadFeatures, requireFeature } from './features.js';
import { hrUserIds, notify } from './notify.js';
import { email, id, optDate, optId, optText, paging, text } from './schemas.js';

export const settingsRouter = Router();
const days = z.coerce.number().int().min(0).max(365);
const steps = z.array(z.enum(['manager', 'hr', 'admin'])).max(3).refine((s) => new Set(s).size === s.length, 'Each step can appear once');
const SETTINGS = {
  company: {
    adminOnly: true,
    schema: z.object({
      name: text(200), address: optText(500), website: optText(200), employee_code_prefix: z.string().trim().regex(/^[A-Z0-9-]{1,12}$/, 'Use capitals, digits and hyphens'),
      signatory_name: optText(150), signatory_email: z.union([z.literal(''), z.null(), email]).optional(), signatory_designation: optText(150), password_login: z.boolean(),
    }),
  },
  approvals: { schema: z.object({ leave: steps, expense: steps, extension: steps.refine((s) => !s.includes('manager'), 'Managers cannot see compensation, so they cannot approve extensions'), payroll: steps.refine((s) => !s.includes('manager'), 'Managers cannot approve payroll') }) },
  reminders: {
    schema: z.object({
      joining_days: days, probation_days: days, end_date_days: days, document_expiry_days: days, certificate_expiry_days: days,
      profile_every_days: days, exit_every_days: days, approvals_every_days: days, timesheet: z.boolean(), attendance: z.boolean(),
    }),
  },
};
const keyParam = validate(z.object({ key: z.enum(Object.keys(SETTINGS)) }), 'params');

settingsRouter.get('/settings/:key', requireHr, keyParam, async (req, res) => res.json({ data: await getSettings(req.params.key) }));
settingsRouter.put('/settings/:key', requireHr, keyParam, async (req, res) => {
  const def = SETTINGS[req.params.key];
  if (def.adminOnly && req.user.role !== 'admin') throw forbidden();
  const value = def.schema.parse(req.body);
  const before = await getSettings(req.params.key);
  await saveSettings(req.params.key, value, req.user.id);
  await audit(req, { action: 'settings.updated', entity: 'settings', ...(diff(before, value) ?? {}), reason: req.params.key });
  res.json({ data: value });
});

// --- Features --------------------------------------------------------------
settingsRouter.get('/features', requireHr, async (_req, res) => {
  const features = await loadFeatures();
  res.json({ data: Object.entries(FEATURES).map(([key, def]) => ({ key, name: def.name, hint: def.hint, ...features[key] })) });
});
settingsRouter.put(
  '/features/:key', requireHr, validate(z.object({ key: z.enum(Object.keys(FEATURES)) }), 'params'),
  validate(z.object({ enabled: z.boolean(), category_ids: z.array(id).nullish(), employee_overrides: z.record(z.string().regex(/^\d+$/), z.boolean()).optional() })),
  async (req, res) => {
    const { key } = req.params;
    const before = (await loadFeatures())[key];
    const after = { enabled: req.body.enabled, category_ids: req.body.category_ids?.length ? req.body.category_ids : null, employee_overrides: req.body.employee_overrides ?? before.employee_overrides };
    await query(
      `INSERT INTO feature_settings (feature_key, enabled, category_ids, employee_overrides, updated_by) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), category_ids = VALUES(category_ids), employee_overrides = VALUES(employee_overrides), updated_by = VALUES(updated_by)`,
      [key, after.enabled ? 1 : 0, after.category_ids && JSON.stringify(after.category_ids), JSON.stringify(after.employee_overrides), req.user.id],
    );
    await audit(req, { action: 'feature.updated', entity: 'feature', before, after, reason: FEATURES[key].name });
    res.json({ data: { key, ...after } });
  },
);

// --- Email -------------------------------------------------------------------
settingsRouter.get('/email-templates', requireHr, async (_req, res) => {
  const { EMAIL_TEMPLATES } = await import('../../db/defaults.js');
  const rows = await query('SELECT * FROM email_templates ORDER BY name');
  res.json({ data: rows.map((r) => ({ ...r, placeholders: EMAIL_TEMPLATES.find((t) => t.key === r.template_key)?.placeholders ?? [] })) });
});
settingsRouter.put('/email-templates/:id', requireHr, validate(z.object({ id }), 'params'), validate(z.object({ subject: text(255), body: text(20_000) })), async (req, res) => {
  const before = await findRow('email_templates', req.params.id);
  if (!before) throw notFound();
  if (before.template_key === 'otp' && !req.body.body.includes('{{code}}')) throw badRequest('Keep {{code}} in the message, or nobody can sign in');
  if (before.template_key === 'otp' && req.body.subject.includes('{{code}}')) throw badRequest('Keep the code out of the subject: subjects are stored in the email log');
  await updateRow('email_templates', before.id, { ...req.body, updated_by: req.user.id });
  await audit(req, { action: 'email_template.updated', entity: 'email_template', id: before.id, ...(diff(before, req.body) ?? {}) });
  res.json({ data: await findRow('email_templates', before.id) });
});
settingsRouter.get('/email-logs', requireHr, validate(z.object({ ...paging, search: optText(200), status: z.enum(['accepted', 'failed', 'skipped']).optional().or(z.literal('')) }), 'query'), async (req, res) => {
  const { page, pageSize, search, status } = req.validatedQuery;
  const where = ['1 = 1'];
  const args = [];
  if (search) where.push('(l.recipient LIKE ? OR l.subject LIKE ?)') && args.push(likePattern(search), likePattern(search));
  if (status) where.push('l.status = ?') && args.push(status);
  const [{ total }] = await query(`SELECT COUNT(*) AS total FROM email_logs l WHERE ${where.join(' AND ')}`, args);
  const rows = await query(
    `SELECT l.id, l.recipient, l.sender, l.subject, l.template_key, l.status, l.failure_reason, l.attempts, l.next_retry_at, l.created_at, e.full_name AS employee_name
       FROM email_logs l LEFT JOIN employees e ON e.id = l.employee_id WHERE ${where.join(' AND ')} ORDER BY l.id DESC LIMIT ? OFFSET ?`,
    [...args, pageSize, (page - 1) * pageSize],
  );
  res.json({ data: rows, total: Number(total) });
});
const admin = [authenticate, authorize('system:manage')];
settingsRouter.get('/smtp', admin, (_req, res) => {
  const { host, port, secure, user, from } = config.smtp;
  res.json({ data: { configured: isEmailConfigured(), host, port, secure, user, from } });
});
settingsRouter.post('/smtp/test', admin, validate(z.object({ to: email })), async (req, res) => {
  try {
    await sendTestEmail(req.body.to);
  } catch (err) {
    throw new AppError(502, 'SMTP_FAILED', `The mail server refused: ${err.message}`);
  }
  await audit(req, { action: 'smtp.tested', entity: 'settings' });
  res.json({ ok: true });
});

// --- Audit log -----------------------------------------------------------------
settingsRouter.get('/audit', authenticate, authorize('audit:read'), validate(z.object({ ...paging, entity: optText(60), employeeId: optId, search: optText(100), from: optDate, to: optDate }), 'query'), async (req, res) => {
  const { rows, total } = await listAudit(req.validatedQuery);
  res.json({ data: rows, total });
});

// --- Announcements ---------------------------------------------------------------
settingsRouter.get('/announcements', person, async (_req, res) => {
  res.json({ data: await query('SELECT a.id, a.title, a.message, a.created_at, u.name AS author FROM announcements a LEFT JOIN users u ON u.id = a.created_by ORDER BY a.id DESC LIMIT 20') });
});
settingsRouter.post('/announcements', requireHr, validate(z.object({ title: text(200), message: text(5000), send_email: z.boolean().default(false) })), async (req, res) => {
  const { send_email: sendEmail, ...row } = req.body;
  const announcementId = await insert('announcements', { ...row, created_by: req.user.id });
  await audit(req, { action: 'announcement.created', entity: 'announcement', id: announcementId, after: row });
  const users = await query("SELECT user_id FROM employees WHERE user_id IS NOT NULL AND status <> 'exited'");
  res.status(201).json({ data: { id: announcementId } });
  await notify({ userIds: users.map((u) => u.user_id), title: row.title, message: row.message, link: '/', template: sendEmail ? 'announcement' : undefined });
});

// --- HR helpdesk ------------------------------------------------------------------
settingsRouter.get('/helpdesk', person, async (req, res) => {
  const mine = !isHr(req);
  const tickets = await query(
    `SELECT t.*, e.full_name AS employee_name FROM helpdesk_tickets t JOIN employees e ON e.id = t.employee_id ${mine ? 'WHERE t.employee_id = ?' : ''} ORDER BY t.status, t.updated_at DESC LIMIT 200`,
    mine ? [req.employee?.id ?? 0] : [],
  );
  const messages = tickets.length ? await query('SELECT m.*, u.name AS author FROM helpdesk_messages m JOIN users u ON u.id = m.user_id WHERE m.ticket_id IN (?) ORDER BY m.id', [tickets.map((t) => t.id)]) : [];
  res.json({ data: tickets.map((t) => ({ ...t, messages: messages.filter((m) => m.ticket_id === t.id) })) });
});
settingsRouter.post('/helpdesk', person, requireFeature('self_service'), validate(z.object({ ticket_id: optId, subject: optText(200), message: text(5000), resolve: z.boolean().default(false) })), async (req, res) => {
  let ticket = req.body.ticket_id ? await findRow('helpdesk_tickets', req.body.ticket_id) : null;
  if (req.body.ticket_id && (!ticket || (!isHr(req) && Number(ticket.employee_id) !== Number(req.employee?.id)))) throw notFound('Request not found');
  if (!ticket) {
    if (!req.employee) throw forbidden('Your account has no employee record');
    if (!req.body.subject) throw badRequest('Enter a subject');
    ticket = await findRow('helpdesk_tickets', await insert('helpdesk_tickets', { employee_id: req.employee.id, subject: req.body.subject }));
  }
  await insert('helpdesk_messages', { ticket_id: ticket.id, user_id: req.user.id, message: req.body.message });
  await updateRow('helpdesk_tickets', ticket.id, { status: req.body.resolve ? 'resolved' : 'open', updated_at: new Date() });
  const owner = await findRow('employees', ticket.employee_id);
  const fromOwner = Number(owner.user_id) === req.user.id;
  await notify({ userIds: fromOwner ? await hrUserIds() : [owner.user_id], title: `HR helpdesk: ${ticket.subject}`, message: req.body.message.slice(0, 300), link: '/helpdesk' });
  res.status(201).json({ data: { id: Number(ticket.id) } });
});
