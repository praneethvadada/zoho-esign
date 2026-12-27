import { Router } from 'express';
import { z } from 'zod';
import { query } from '../../db/pool.js';
import { idParam, validate } from '../../middleware/validate.middleware.js';
import { audit } from '../../services/audit.service.js';
import { addMonths, today } from '../../utils/dates.js';
import { badRequest, conflict, notFound } from '../../utils/errors.js';
import { findRow, insert, updateRow } from '../../utils/sql.js';
import { requireHr, self } from './access.js';
import { requireFeature } from './features.js';
import { claimFile } from './files.js';
import { notify } from './notify.js';
import { id, optDate, optId, optInt, optText, text } from './schemas.js';

export const trainingRouter = Router();
const on = requireFeature('training');
const byId = validate(idParam, 'params');

trainingRouter.get('/mine', self, on, async (req, res) => {
  const rows = await query('SELECT a.*, p.title, p.description, p.file_id, p.link, p.questions, p.pass_percent, p.certificate_months FROM training_assignments a JOIN training_programs p ON p.id = a.program_id WHERE a.employee_id = ? ORDER BY a.status, a.due_date', [req.employee.id]);
  // Never send the correct answers to the person taking the assessment.
  res.json({ data: rows.map((r) => ({ ...r, questions: r.questions.map(({ question, options }) => ({ question, options })) })) });
});
trainingRouter.post('/mine/:id/complete', self, on, byId, validate(z.object({ answers: z.array(z.number().int().min(0)).default([]), feedback: optText(1000) })), async (req, res) => {
  const a = await findRow('training_assignments', req.params.id);
  if (!a || Number(a.employee_id) !== Number(req.employee.id)) throw notFound();
  if (a.status === 'completed') throw conflict('You have already completed this training');
  const p = await findRow('training_programs', a.program_id);
  if (req.body.answers.length !== p.questions.length) throw badRequest('Answer every question');
  const score = p.questions.length ? Math.round((p.questions.filter((q, i) => q.answer === req.body.answers[i]).length / p.questions.length) * 100) : null;
  const passed = score === null || score >= p.pass_percent;
  await updateRow('training_assignments', a.id, { status: passed ? 'completed' : 'failed', score, attempts: a.attempts + 1, feedback: req.body.feedback, completed_at: passed ? new Date() : null, certificate_expires_on: passed && p.certificate_months ? addMonths(today(), p.certificate_months) : null });
  await audit(req, { action: passed ? 'training.completed' : 'training.failed', entity: 'training', id: a.id, employeeId: a.employee_id, after: { score } });
  res.json({ data: { passed, score, pass_percent: p.pass_percent } });
});

trainingRouter.use(requireHr, on);
trainingRouter.get('/', async (_req, res) => {
  const [programs, assignments] = await Promise.all([
    query('SELECT * FROM training_programs ORDER BY is_archived, title'),
    query('SELECT a.*, p.title, e.full_name FROM training_assignments a JOIN training_programs p ON p.id = a.program_id JOIN employees e ON e.id = a.employee_id ORDER BY a.id DESC LIMIT 1000'),
  ]);
  res.json({ data: { programs, assignments } });
});
const program = z.object({
  title: text(200), description: optText(10_000), file_id: optId, link: z.preprocess((v) => (v === '' ? null : v), z.url({ protocol: /^https?$/, message: 'Enter a web address' }).max(500).nullish()),
  questions: z.array(z.object({ question: text(500), options: z.array(text(300)).min(2).max(8), answer: z.coerce.number().int().min(0) }).refine((q) => q.answer < q.options.length, 'Choose the correct option')).max(100).default([]),
  pass_percent: z.coerce.number().int().min(1).max(100).default(60), certificate_months: optInt(1, 120), is_archived: z.boolean().default(false),
});
trainingRouter.post('/', validate(program), async (req, res) => {
  await claimFile(req, req.body.file_id, 'training');
  const programId = await insert('training_programs', req.body);
  await audit(req, { action: 'training.program_created', entity: 'training_program', id: programId, after: { title: req.body.title } });
  res.status(201).json({ data: { id: programId } });
});
trainingRouter.put('/:id', byId, validate(program), async (req, res) => {
  const before = await findRow('training_programs', req.params.id);
  if (!before) throw notFound();
  if (Number(before.file_id) !== Number(req.body.file_id)) await claimFile(req, req.body.file_id, 'training');
  await updateRow('training_programs', before.id, req.body);
  await audit(req, { action: 'training.program_updated', entity: 'training_program', id: before.id, after: { title: req.body.title } });
  res.json({ ok: true });
});
trainingRouter.post('/:id/assign', byId, validate(z.object({ employee_ids: z.array(id).min(1).max(1000), due_date: optDate })), async (req, res) => {
  const p = await findRow('training_programs', req.params.id);
  if (!p || p.is_archived) throw notFound('Training not found');
  const people = await query("SELECT id, user_id FROM employees WHERE id IN (?) AND status <> 'exited'", [req.body.employee_ids]);
  const have = new Set((await query('SELECT employee_id FROM training_assignments WHERE program_id = ?', [p.id])).map((r) => Number(r.employee_id)));
  const fresh = people.filter((e) => !have.has(Number(e.id)));
  if (!fresh.length) throw conflict('Everyone selected already has this training');
  for (const e of fresh) await insert('training_assignments', { program_id: p.id, employee_id: e.id, due_date: req.body.due_date });
  await audit(req, { action: 'training.assigned', entity: 'training_program', id: p.id, after: { employees: fresh.map((e) => Number(e.id)) } });
  await notify({ userIds: fresh.map((e) => e.user_id), title: `Training: ${p.title}`, message: req.body.due_date ? `Please complete it by ${req.body.due_date}.` : 'A training was assigned to you.', link: '/my/training' });
  res.status(201).json({ data: { assigned: fresh.length } });
});
