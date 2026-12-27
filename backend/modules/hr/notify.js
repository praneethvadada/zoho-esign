import { config } from '../../config/index.js';
import { query } from '../../db/pool.js';
import * as Notification from '../../models/Notification.js';
import { sendTemplate } from '../../services/email.service.js';
import { logger } from '../../utils/logger.js';

/**
 * In-app notification, plus an email when `template` is given. Never throws.
 * @param {{userIds:number[], title:string, message:string, link?:string, template?:string, vars?:object, employeeId?:number}} n
 */
export async function notify({ userIds, title, message, link = null, template, vars = {}, employeeId = null }) {
  const ids = [...new Set(userIds.filter(Boolean).map(Number))];
  if (!ids.length) return;
  try {
    const users = await query('SELECT id, name, email FROM users WHERE is_active = 1 AND id IN (?)', [ids]);
    for (const u of users) {
      await Notification.create({ userId: u.id, type: 'hr', title, message, link });
      if (template) {
        await sendTemplate(template, { to: u.email, vars: { name: u.name, title, message, ...vars }, link: link ? `${config.frontendUrl}${link}` : undefined, employeeId });
      }
    }
  } catch (err) {
    logger.error({ err, title }, 'Could not notify');
  }
}

export async function hrUserIds() {
  return (await query("SELECT id FROM users WHERE role = 'hr' AND is_active = 1")).map((r) => Number(r.id));
}
export async function adminUserIds() {
  return (await query("SELECT id FROM users WHERE role = 'admin' AND is_active = 1")).map((r) => Number(r.id));
}

/** True only the first time a key is used, so a reminder never goes out twice. */
export async function once(key) {
  const res = await query('INSERT IGNORE INTO reminder_logs (dedupe_key) VALUES (?)', [key]);
  return res.affectedRows === 1;
}
