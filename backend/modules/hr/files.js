/** Private files (photos, receipts, attachments, signed copies). Every download is permission-checked. */
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../../config/index.js';
import { getPool } from '../../db/pool.js';
import { idParam, validate } from '../../middleware/validate.middleware.js';
import { sha256 } from '../../services/crypto.service.js';
import * as storage from '../../services/storage.service.js';
import { badRequest, notFound } from '../../utils/errors.js';
import { sanitizeFileName, sniffFileType } from '../../utils/fileType.js';
import { findRow, first, insert } from '../../utils/sql.js';
import { isHr, person } from './access.js';

const PURPOSES = {
  photo: { types: ['png', 'jpg'], read: ['self', 'team'] },
  timesheet: { types: ['pdf', 'png', 'jpg', 'docx'], read: ['self', 'team'] },
  receipt: { types: ['pdf', 'png', 'jpg'], read: ['self', 'team'] },
  training: { types: ['pdf', 'png', 'jpg', 'docx'], hr: true, read: ['trainee'] },
  signed_copy: { types: ['pdf'], hr: true, read: [] },
  template: { types: ['pdf', 'docx'], hr: true, read: [] },
  exit: { types: ['pdf', 'png', 'jpg', 'docx'], hr: true, read: [] },
};
const MIME = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };

function detect(buffer) {
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpg';
  return sniffFileType(buffer);
}

export const singleUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.uploads.maxFileSizeMb * 1024 * 1024, files: 1 } }).single('file');

export async function storeFile({ buffer, name, mime, extension, purpose, employeeId = null, userId = null }, db = getPool()) {
  const saved = await storage.save('people', extension, buffer);
  const id = await insert('files', { storage_key: saved.key, file_name: name, mime_type: mime, size: saved.size, sha256: saved.sha256, purpose, employee_id: employeeId, uploaded_by: userId }, db);
  return { id, key: saved.key, sha256: saved.sha256 };
}

/** Check that a file id sent by a form is a file this user uploaded for this purpose. */
export async function claimFile(req, fileId, purpose, employeeId, db = getPool()) {
  if (!fileId) return null;
  const file = await findRow('files', fileId, db);
  if (!file || file.purpose !== purpose || (Number(file.uploaded_by) !== req.user.id && !isHr(req))) throw badRequest('Upload the file again');
  if (file.employee_id && employeeId && Number(file.employee_id) !== Number(employeeId)) throw badRequest('That file belongs to someone else');
  if (employeeId) await db.query('UPDATE files SET employee_id = ? WHERE id = ?', [employeeId, fileId]);
  return Number(fileId);
}

/** Read a stored file, refusing it if it changed on disk. */
export async function readStored(fileId) {
  const file = await findRow('files', fileId);
  if (!file) throw notFound('File not found');
  const buffer = await storage.readBuffer(file.storage_key);
  if (sha256(buffer) !== file.sha256) throw notFound('This file failed its integrity check. Contact an administrator.');
  return { file, buffer };
}

export function sendBuffer(res, { buffer, name, mime, inline = false }) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '');
  res.set({
    'Content-Type': mime,
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.send(buffer);
}

export const filesRouter = Router();
filesRouter.use(person);

filesRouter.post('/', singleUpload, validate(z.object({ purpose: z.enum(Object.keys(PURPOSES)) })), async (req, res) => {
  const rule = PURPOSES[req.body.purpose];
  if (rule.hr && !isHr(req)) throw notFound();
  if (!req.file) throw badRequest('Choose a file');
  const type = detect(req.file.buffer);
  if (!rule.types.includes(type)) throw badRequest(`Use one of these file types: ${rule.types.join(', ').toUpperCase()}`);
  const name = sanitizeFileName(req.file.originalname);
  const { id } = await storeFile({ buffer: req.file.buffer, name, mime: MIME[type], extension: type, purpose: req.body.purpose, employeeId: isHr(req) ? null : req.employee?.id, userId: req.user.id });
  res.status(201).json({ data: { id, file_name: name } });
});

filesRouter.get('/:id', validate(idParam, 'params'), async (req, res) => {
  const row = await findRow('files', req.params.id);
  const rule = row && PURPOSES[row.purpose];
  const owner = Number(row?.employee_id);
  const allowed =
    rule &&
    (isHr(req) || Number(row.uploaded_by) === req.user.id ||
      (rule.read.includes('self') && owner && owner === Number(req.employee?.id)) ||
      (rule.read.includes('team') && req.teamIds.includes(owner)) ||
      (rule.read.includes('trainee') && req.employee &&
        (await first('SELECT 1 AS ok FROM training_assignments a JOIN training_programs p ON p.id = a.program_id WHERE p.file_id = ? AND a.employee_id = ?', [row.id, req.employee.id]))));
  if (!allowed) throw notFound('File not found');
  const { file, buffer } = await readStored(row.id);
  sendBuffer(res, { buffer, name: file.file_name, mime: file.mime_type, inline: req.query.disposition === 'inline' });
});
