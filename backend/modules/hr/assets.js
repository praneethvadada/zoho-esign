import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../../db/pool.js';
import { idParam, validate } from '../../middleware/validate.middleware.js';
import { audit, diff } from '../../services/audit.service.js';
import { conflict, notFound } from '../../utils/errors.js';
import { findRow, first, insert, updateRow } from '../../utils/sql.js';
import { requireHr, self } from './access.js';
import { requireFeature } from './features.js';
import { notify } from './notify.js';
import { date, id, optDate, optMoney, optText, text } from './schemas.js';

export const assetsRouter = Router();
const on = requireFeature('assets');
const byId = validate(idParam, 'params');

assetsRouter.get('/mine', self, on, async (req, res) => res.json({ data: await query('SELECT x.*, a.name, a.asset_tag, a.category, a.serial_number FROM asset_assignments x JOIN assets a ON a.id = x.asset_id WHERE x.employee_id = ? ORDER BY x.returned_on IS NOT NULL, x.id DESC', [req.employee.id]) }));
assetsRouter.post('/mine/:id/acknowledge', self, on, byId, async (req, res) => {
  const x = await findRow('asset_assignments', req.params.id);
  if (!x || Number(x.employee_id) !== Number(req.employee.id)) throw notFound();
  if (!x.acknowledged_at) {
    await updateRow('asset_assignments', x.id, { acknowledged_at: new Date() });
    await audit(req, { action: 'asset.acknowledged', entity: 'asset', id: x.asset_id, employeeId: x.employee_id });
  }
  res.json({ ok: true });
});

assetsRouter.use(requireHr, on);
assetsRouter.get('/', async (_req, res) => res.json({ data: await query('SELECT a.*, x.id AS assignment_id, x.assigned_on, x.acknowledged_at, e.id AS employee_id, e.full_name AS employee_name FROM assets a LEFT JOIN asset_assignments x ON x.asset_id = a.id AND x.returned_on IS NULL LEFT JOIN employees e ON e.id = x.employee_id ORDER BY a.asset_tag') }));
const asset = z.object({ asset_tag: text(80), name: text(200), category: text(80), serial_number: optText(150), purchase_date: optDate, warranty_until: optDate, item_condition: text(60).default('Good'), notes: optText(1000), status: z.enum(['available', 'maintenance', 'retired']).optional() });
const uniqueTag = async (tag, except = 0) => {
  if (await first('SELECT id FROM assets WHERE asset_tag = ? AND id <> ?', [tag, except])) throw conflict('That asset tag is already used', [{ path: 'asset_tag', message: 'Already used' }]);
};
assetsRouter.post('/', validate(asset), async (req, res) => {
  await uniqueTag(req.body.asset_tag);
  const assetId = await insert('assets', req.body);
  await audit(req, { action: 'asset.created', entity: 'asset', id: assetId, after: req.body });
  res.status(201).json({ data: { id: assetId } });
});
assetsRouter.get('/:id', byId, async (req, res) => {
  const row = await findRow('assets', req.params.id);
  if (!row) throw notFound();
  const [history, maintenance] = await Promise.all([
    query('SELECT x.*, e.full_name FROM asset_assignments x JOIN employees e ON e.id = x.employee_id WHERE x.asset_id = ? ORDER BY x.id DESC', [row.id]),
    query('SELECT * FROM asset_maintenance WHERE asset_id = ? ORDER BY performed_on DESC', [row.id]),
  ]);
  res.json({ data: { ...row, history, maintenance } });
});
assetsRouter.put('/:id', byId, validate(asset), async (req, res) => {
  const before = await findRow('assets', req.params.id);
  if (!before) throw notFound();
  await uniqueTag(req.body.asset_tag, before.id);
  if (before.status === 'assigned') {
    if (req.body.status) throw conflict('Record the return before changing its status');
  }
  await updateRow('assets', before.id, req.body);
  await audit(req, { action: 'asset.updated', entity: 'asset', id: before.id, ...(diff(before, req.body) ?? {}) });
  res.json({ ok: true });
});
assetsRouter.post('/:id/assign', byId, validate(z.object({ employee_id: id, assigned_on: date, notes: optText(1000) })), async (req, res) => {
  const e = await findRow('employees', req.body.employee_id);
  if (!e || e.status === 'exited') throw notFound('Employee not found');
  const row = await withTransaction(async (conn) => {
    const a = await findRow('assets', req.params.id, conn, { lock: true });
    if (!a) throw notFound();
    if (a.status !== 'available') throw conflict(`This asset is ${a.status === 'assigned' ? 'already assigned' : a.status}`);
    await insert('asset_assignments', { asset_id: a.id, ...req.body, condition_out: a.item_condition, assigned_by: req.user.id }, conn);
    await updateRow('assets', a.id, { status: 'assigned' }, conn);
    await audit(req, { action: 'asset.assigned', entity: 'asset', id: a.id, employeeId: e.id, after: { asset: a.asset_tag } }, conn);
    return a;
  });
  await notify({ userIds: [e.user_id], title: `${row.name} was assigned to you`, message: 'Please confirm you received it.', link: '/my/assets' });
  res.status(201).json({ ok: true });
});
assetsRouter.post('/:id/return', byId, validate(z.object({ returned_on: date, condition_in: text(60), notes: optText(1000), needs_maintenance: z.boolean().default(false) })), async (req, res) => {
  await withTransaction(async (conn) => {
    const x = await first('SELECT * FROM asset_assignments WHERE asset_id = ? AND returned_on IS NULL FOR UPDATE', [req.params.id], conn);
    if (!x) throw conflict('This asset is not assigned');
    if (req.body.returned_on < x.assigned_on) throw conflict('The return date is before it was assigned');
    await updateRow('asset_assignments', x.id, { returned_on: req.body.returned_on, condition_in: req.body.condition_in, notes: req.body.notes ?? x.notes }, conn);
    await updateRow('assets', x.asset_id, { status: req.body.needs_maintenance ? 'maintenance' : 'available', item_condition: req.body.condition_in }, conn);
    await audit(req, { action: 'asset.returned', entity: 'asset', id: x.asset_id, employeeId: x.employee_id, after: { condition: req.body.condition_in } }, conn);
  });
  res.json({ ok: true });
});
assetsRouter.post('/:id/maintenance', byId, validate(z.object({ performed_on: date, description: text(1000), cost: optMoney })), async (req, res) => {
  if (!(await findRow('assets', req.params.id))) throw notFound();
  await insert('asset_maintenance', { asset_id: req.params.id, ...req.body });
  await audit(req, { action: 'asset.maintained', entity: 'asset', id: req.params.id, after: req.body });
  res.status(201).json({ ok: true });
});
