/** Master data: one set of routes for every simple list HR maintains. Entries are archived, never deleted. */
import { Router } from 'express';
import { z } from 'zod';
import { query } from '../../db/pool.js';
import { validate } from '../../middleware/validate.middleware.js';
import { audit, diff } from '../../services/audit.service.js';
import { conflict, notFound } from '../../utils/errors.js';
import { findRow, insert, updateRow } from '../../utils/sql.js';
import { person, requireHr } from './access.js';
import { policySchema } from './policies.js';
import { date, optDate, optId, optText, optTime, text, weekdays } from './schemas.js';

const flag = z.boolean().default(false);
const MASTERS = {
  branches: z.object({ name: text(150), address: optText(500) }),
  departments: z.object({ name: text(150), description: optText(500), head_employee_id: optId }),
  designations: z.object({ name: text(150), description: optText(500) }),
  employment_categories: z.object({ name: text(150), is_intern: flag, policies: policySchema }),
  shifts: z.object({
    name: text(150), start_time: optTime, end_time: optTime, break_minutes: z.coerce.number().int().min(0).max(600).default(0),
    required_hours: z.coerce.number().min(0.5).max(24), grace_minutes: z.coerce.number().int().min(0).max(240).default(0), work_days: weekdays, effective_date: optDate,
  }),
  holidays: z.object({ name: text(150), holiday_date: date, branch_id: optId }),
  leave_types: z.object({
    name: text(150), is_paid: z.boolean().default(true), annual_quota: z.preprocess((v) => (v === '' ? null : v), z.coerce.number().min(0).max(366).nullish()),
    accrual: z.enum(['annual', 'monthly']).default('annual'), needs_hr: flag,
  }),
};
const params = validate(z.object({ kind: z.enum(Object.keys(MASTERS)), id: z.coerce.number().int().positive().optional() }), 'params');
const parse = (req) => MASTERS[req.params.kind].extend({ is_archived: z.boolean().optional() }).parse(req.body);
const slug = (name) => name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 32) || 'ITEM';

export const mastersRouter = Router();

/** Names for forms and filters; available to every signed-in person. */
mastersRouter.get('/', person, async (_req, res) => {
  const lists = await Promise.all(Object.keys(MASTERS).map((kind) => query(`SELECT * FROM ${kind} ORDER BY is_archived, ${kind === 'holidays' ? 'holiday_date' : 'name'}`)));
  res.json({ data: Object.fromEntries(Object.keys(MASTERS).map((kind, i) => [kind, lists[i]])) });
});

mastersRouter.post('/:kind', requireHr, params, async (req, res) => {
  const { kind } = req.params;
  const row = parse(req);
  if (kind !== 'holidays') {
    row.code = slug(row.name);
    const taken = await query(`SELECT code FROM ${kind} WHERE code LIKE ?`, [`${row.code}%`]);
    if (taken.length) row.code = `${row.code}_${Date.now().toString(36).toUpperCase()}`;
  }
  const id = await insert(kind, row);
  await audit(req, { action: 'master.created', entity: kind, id, after: row });
  res.status(201).json({ data: await findRow(kind, id) });
});

mastersRouter.put('/:kind/:id', requireHr, params, async (req, res) => {
  const { kind, id } = req.params;
  const before = await findRow(kind, id);
  if (!before) throw notFound();
  const row = parse(req);
  if (row.is_archived && !before.is_archived && ['departments', 'designations', 'employment_categories'].includes(kind)) {
    const column = { departments: 'department_id', designations: 'designation_id', employment_categories: 'category_id' }[kind];
    const [{ n }] = await query(`SELECT COUNT(*) AS n FROM employees WHERE ${column} = ? AND status <> 'exited'`, [id]);
    if (n) throw conflict(`${n} current ${n === 1 ? 'person uses' : 'people use'} "${before.name}". Move them first.`);
  }
  const changes = diff({ ...before, is_archived: Boolean(before.is_archived) }, row);
  if (changes) {
    await updateRow(kind, id, row);
    await audit(req, { action: 'master.updated', entity: kind, id, ...changes });
  }
  res.json({ data: await findRow(kind, id) });
});
