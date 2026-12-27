import { getPool, query } from '../db/pool.js';
import { insert } from '../utils/sql.js';

/** Never written to the audit log, even encrypted. */
const SECRET = /encrypted|password|token|code_hash/i;
const clean = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET.test(k) && x ? '[protected]' : x])) : v);

/**
 * Central, append-only audit log. There is intentionally no update or delete.
 * @param {{user?:object, ip?:string}} actor usually the request
 */
export async function audit(actor, { action, entity, id = null, employeeId = null, before, after, reason }, db = getPool()) {
  await insert('audit_logs', {
    user_id: actor?.user?.id ?? null,
    user_name: actor?.user?.name ?? 'System',
    action,
    entity_type: entity,
    entity_id: id,
    employee_id: employeeId ?? (entity === 'employee' ? id : null),
    old_value: clean(before),
    new_value: clean(after),
    reason: reason ? String(reason).slice(0, 1000) : null,
    ip_address: actor?.ip ?? null,
  }, db);
}

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null) || (a != null && b != null && typeof a !== 'object' && typeof b !== 'object' && String(Number(a)) !== 'NaN' && Number(a) === Number(b));

/** Only the fields that actually changed: { before, after } or null. */
export function diff(oldRow, patch) {
  const keys = Object.keys(patch).filter((k) => patch[k] !== undefined && !same(oldRow[k], patch[k]));
  if (!keys.length) return null;
  return { before: Object.fromEntries(keys.map((k) => [k, oldRow[k] ?? null])), after: Object.fromEntries(keys.map((k) => [k, patch[k]])) };
}

export async function listAudit({ entity, employeeId, search, from, to, page = 1, pageSize = 50 }) {
  const where = ['1 = 1'];
  const params = [];
  if (entity) where.push('a.entity_type = ?') && params.push(entity);
  if (employeeId) where.push('a.employee_id = ?') && params.push(employeeId);
  if (search) where.push('(a.action LIKE ? OR a.user_name LIKE ?)') && params.push(`%${search}%`, `%${search}%`);
  if (from) where.push('a.created_at >= ?') && params.push(from);
  if (to) where.push('a.created_at < DATE_ADD(?, INTERVAL 1 DAY)') && params.push(to);
  const [{ total }] = await query(`SELECT COUNT(*) AS total FROM audit_logs a WHERE ${where.join(' AND ')}`, params);
  const rows = await query(
    `SELECT a.*, e.full_name AS employee_name FROM audit_logs a LEFT JOIN employees e ON e.id = a.employee_id
      WHERE ${where.join(' AND ')} ORDER BY a.id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize],
  );
  return { rows, total: Number(total) };
}
