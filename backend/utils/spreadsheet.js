import { readSheet } from 'read-excel-file/node';
import writeExcelFile from 'write-excel-file/node';

/** Text that a spreadsheet would run as a formula is stored as plain text. */
const safe = (v) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

/** @param {{key:string,label:string}[]} columns */
export async function toXlsx(columns, rows) {
  const cell = (v) => {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return { type: Number, value: v };
    return { type: String, value: String(v instanceof Date ? v.toISOString().slice(0, 16).replace('T', ' ') : v) };
  };
  const data = [columns.map((c) => ({ value: c.label, type: String, fontWeight: 'bold' })), ...rows.map((r) => columns.map((c) => cell(r[c.key])))];
  return writeExcelFile(data, { columns: columns.map((c) => ({ width: Math.max(12, c.label.length + 4) })) }).toBuffer();
}

export function toCsv(columns, rows) {
  const cell = (v) => {
    const text = String(typeof v === 'number' ? v : safe(v instanceof Date ? v.toISOString() : (v ?? '')));
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return Buffer.from(`\uFEFF${[columns.map((c) => cell(c.label)), ...rows.map((r) => columns.map((c) => cell(r[c.key])))].map((r) => r.join(',')).join('\r\n')}\r\n`);
}

/** First sheet as objects keyed by its header row. */
export async function fromXlsx(buffer) {
  const [header = [], ...rows] = await readSheet(buffer);
  return rows
    .filter((r) => r.some((c) => c !== null && c !== ''))
    .map((r) => Object.fromEntries(header.map((h, i) => [String(h ?? '').trim(), r[i] instanceof Date ? r[i].toISOString().slice(0, 10) : r[i] === null || r[i] === undefined ? '' : String(r[i]).trim()])));
}
