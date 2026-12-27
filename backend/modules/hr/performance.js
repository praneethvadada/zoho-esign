import { Router } from 'express';
import { z } from 'zod';
import { query } from '../../db/pool.js';
import { idParam, validate } from '../../middleware/validate.middleware.js';
import { audit, diff } from '../../services/audit.service.js';
import { badRequest, conflict, forbidden, notFound } from '../../utils/errors.js';
import { findRow, first, insert, updateRow } from '../../utils/sql.js';
import { isHr, person, relationTo } from './access.js';
import { requireFeature } from './features.js';
import { notify } from './notify.js';
import { id, optDate, optId, optInt, optText, text } from './schemas.js';

export const performanceRouter = Router();
performanceRouter.use(person, (req, _res, next) => {
  // A supervisor's work with their team does not depend on their own eligibility.
  req.teamRoute = req.teamIds.length > 0;
  next();
}, requireFeature('performance'));
const byId = validate(idParam, 'params');

/** People the user can open here: themselves, their team, or everyone for HR. */
async function visible(req, scope) {
  if (scope === 'me') return req.employee ? [Number(req.employee.id)] : [];
  if (isHr(req)) return (await query("SELECT id FROM employees WHERE status <> 'exited'")).map((r) => Number(r.id));
  return req.teamIds;
}

performanceRouter.get('/', validate(z.object({ scope: z.enum(['me', 'team']).default('me'), employee_id: optId }), 'query'), async (req, res) => {
  const { scope, employee_id: employeeId } = req.validatedQuery;
  if (employeeId) relationTo(req, employeeId);
  const ids = employeeId ? [employeeId] : await visible(req, scope);
  if (!ids.length) return res.json({ data: { goals: [], reviews: [], feedback: [] } });
  const own = Number(req.employee?.id);
  const [goals, reviews, feedback] = await Promise.all([
    query('SELECT g.*, e.full_name FROM employee_goals g JOIN employees e ON e.id = g.employee_id WHERE g.employee_id IN (?) ORDER BY g.status, g.due_date', [ids]),
    query('SELECT r.*, e.full_name, u.name AS reviewer FROM performance_reviews r JOIN employees e ON e.id = r.employee_id LEFT JOIN users u ON u.id = r.reviewer_id WHERE r.employee_id IN (?) ORDER BY r.id DESC LIMIT 500', [ids]),
    query('SELECT f.*, e.full_name, u.name AS author FROM performance_feedback f JOIN employees e ON e.id = f.employee_id LEFT JOIN users u ON u.id = f.created_by WHERE f.employee_id IN (?) ORDER BY f.id DESC LIMIT 200', [ids]),
  ]);
  // The employee sees the review once it is completed; promotion and increment recommendations stay with HR and managers.
  const safe = reviews.map((r) => (Number(r.employee_id) !== own || isHr(req) ? r : { ...r, recommend_promotion: undefined, recommend_increment: undefined, ...(r.status === 'completed' ? {} : { feedback: null, rating: null }) }));
  return res.json({ data: { goals, reviews: safe, feedback } });
});

const lead = (req, employeeId) => relationTo(req, employeeId, ['hr', 'team']);
const userOf = async (employeeId) => (await findRow('employees', employeeId)).user_id;

performanceRouter.post('/goals', validate(z.object({ employee_id: id, kind: z.enum(['goal', 'kpi', 'improvement']).default('goal'), title: text(200), description: optText(5000), target: optText(200), due_date: optDate })), async (req, res) => {
  lead(req, req.body.employee_id);
  const goalId = await insert('employee_goals', { ...req.body, created_by: req.user.id });
  await audit(req, { action: 'goal.created', entity: 'goal', id: goalId, employeeId: req.body.employee_id, after: { title: req.body.title, kind: req.body.kind } });
  await notify({ userIds: [await userOf(req.body.employee_id)], title: req.body.kind === 'improvement' ? 'New improvement plan item' : 'New goal', message: req.body.title, link: '/my/performance' });
  res.status(201).json({ data: { id: goalId } });
});
performanceRouter.put('/goals/:id', byId, validate(z.object({ progress: z.coerce.number().int().min(0).max(100), status: z.enum(['open', 'achieved', 'missed', 'cancelled']).optional() })), async (req, res) => {
  const goal = await findRow('employee_goals', req.params.id);
  if (!goal) throw notFound();
  const relation = relationTo(req, goal.employee_id);
  if (relation === 'self' && req.body.status && req.body.status !== goal.status) throw forbidden('Your manager decides the outcome of a goal');
  await updateRow('employee_goals', goal.id, req.body);
  await audit(req, { action: 'goal.updated', entity: 'goal', id: goal.id, employeeId: goal.employee_id, ...(diff(goal, req.body) ?? {}) });
  res.json({ ok: true });
});

performanceRouter.post('/reviews', validate(z.object({ employee_ids: z.array(id).min(1).max(500), period_type: z.enum(['monthly', 'quarterly', 'annual']), period_label: text(60) })), async (req, res) => {
  const { employee_ids: ids, ...period } = req.body;
  for (const e of ids) lead(req, e);
  let created = 0;
  for (const e of new Set(ids)) {
    if (await first('SELECT id FROM performance_reviews WHERE employee_id = ? AND period_type = ? AND period_label = ?', [e, period.period_type, period.period_label])) continue;
    const reviewId = await insert('performance_reviews', { ...period, employee_id: e, created_by: req.user.id });
    await audit(req, { action: 'review.started', entity: 'review', id: reviewId, employeeId: e, after: period });
    await notify({ userIds: [await userOf(e)], title: `Self-assessment for ${period.period_label}`, message: 'Write your self-assessment to start the review.', link: '/my/performance' });
    created++;
  }
  if (!created) throw conflict('These reviews already exist');
  res.status(201).json({ data: { created } });
});
performanceRouter.post('/reviews/:id/self', byId, validate(z.object({ self_assessment: text(10_000) })), async (req, res) => {
  const r = await findRow('performance_reviews', req.params.id);
  if (!r) throw notFound();
  relationTo(req, r.employee_id, ['self']);
  if (r.status === 'completed') throw conflict('This review is already completed');
  await updateRow('performance_reviews', r.id, { self_assessment: req.body.self_assessment, status: 'manager_review' });
  await audit(req, { action: 'review.self_assessed', entity: 'review', id: r.id, employeeId: r.employee_id });
  res.json({ ok: true });
});
performanceRouter.post('/reviews/:id/complete', byId, validate(z.object({ feedback: text(10_000), rating: optInt(1, 5), recommend_promotion: z.boolean().default(false), recommend_increment: z.boolean().default(false) })), async (req, res) => {
  const r = await findRow('performance_reviews', req.params.id);
  if (!r) throw notFound();
  lead(req, r.employee_id);
  if (Number(r.employee_id) === Number(req.employee?.id) && req.user.role !== 'admin') throw forbidden('Someone else must complete your review');
  if (r.status === 'completed') throw conflict('This review is already completed');
  if (!req.body.rating) throw badRequest('Choose a rating');
  await updateRow('performance_reviews', r.id, { ...req.body, status: 'completed', reviewer_id: req.user.id, completed_at: new Date() });
  await audit(req, { action: 'review.completed', entity: 'review', id: r.id, employeeId: r.employee_id, after: { rating: req.body.rating, recommend_promotion: req.body.recommend_promotion, recommend_increment: req.body.recommend_increment } });
  await notify({ userIds: [await userOf(r.employee_id)], title: `Your ${r.period_label} review is ready`, message: 'Open Performance to read it.', link: '/my/performance' });
  res.json({ ok: true });
});
performanceRouter.post('/feedback', validate(z.object({ employee_id: id, message: text(5000) })), async (req, res) => {
  lead(req, req.body.employee_id);
  const feedbackId = await insert('performance_feedback', { ...req.body, created_by: req.user.id });
  await audit(req, { action: 'feedback.given', entity: 'feedback', id: feedbackId, employeeId: req.body.employee_id });
  await notify({ userIds: [await userOf(req.body.employee_id)], title: 'New feedback', message: 'You received feedback on your work.', link: '/my/performance' });
  res.status(201).json({ data: { id: feedbackId } });
});
