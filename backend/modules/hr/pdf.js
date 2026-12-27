/**
 * PDF rendering. Document text uses a small, plain markup (headings, bullets,
 * **bold**, signature blocks), so nothing HR types can run as code.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { formatLong } from '../../utils/dates.js';

const fontRoot = path.dirname(createRequire(import.meta.url).resolve('@expo-google-fonts/noto-sans/package.json'));
const FONTS = { regular: `${fontRoot}/400Regular/NotoSans_400Regular.ttf`, bold: `${fontRoot}/700Bold/NotoSans_700Bold.ttf` };
const PAGE = { width: 595.28, height: 841.89 };
const M = 60;
const WIDTH = PAGE.width - 2 * M;
const BOTTOM = PAGE.height - 70;
const SIGNATURE = { width: 200, height: 48, block: 114 };

function create(title, company) {
  const doc = new PDFDocument({ size: 'A4', margins: { top: M, bottom: 60, left: M, right: M }, bufferPages: true, info: { Title: title, Author: company.name } });
  doc.registerFont('regular', FONTS.regular).registerFont('bold', FONTS.bold).font('regular').fontSize(10.5);
  const done = new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', (c) => chunks.push(c)).on('end', () => resolve(Buffer.concat(chunks))).on('error', reject);
  });
  return { doc, done };
}

function letterhead(doc, company) {
  doc.font('bold').fontSize(13).fillColor('#1f2a5c').text(company.name, M, 44, { width: WIDTH });
  const line = [company.address, company.website].filter(Boolean).join('  |  ');
  if (line) doc.font('regular').fontSize(8.5).fillColor('#555').text(line, { width: WIDTH });
  doc.moveDown(0.5).strokeColor('#c5cbe3').lineWidth(1).moveTo(M, doc.y).lineTo(M + WIDTH, doc.y).stroke();
  doc.moveDown(1).fillColor('#111').font('regular').fontSize(10.5);
}

function footers(doc, text) {
  const { count } = doc.bufferedPageRange();
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0; // writing in the margin must not start a new page
    doc.font('regular').fontSize(8).fillColor('#777').text(`${text}  |  Page ${i + 1} of ${count}`, M, PAGE.height - 40, { width: WIDTH, align: 'center', lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
  return count;
}

function rich(doc, text, options = {}) {
  const parts = text.split(/(\*\*[^*]+\*\*)/).filter(Boolean);
  parts.forEach((part, i) => {
    const bold = /^\*\*[^*]+\*\*$/.test(part);
    doc.font(bold ? 'bold' : 'regular').text(bold ? part.slice(2, -2) : part, { ...options, width: options.width ?? WIDTH, continued: i < parts.length - 1 });
  });
  doc.font('regular');
}

/**
 * @param {{company:object, title:string, body:string, reference?:string, signers?:Record<string,{name:string, designation?:string}>}} input
 * @returns {Promise<{buffer:Buffer, pages:{width:number,height:number}[], anchors:{role:string,page:number,x:number,y:number,width:number,height:number}[]}>}
 *   anchors: where each signature goes, in PDF points from the top-left corner (the signing engine's convention)
 */
export async function renderDocument({ company, title, body, reference = '', signers = {} }) {
  const { doc, done } = create(title, company);
  const anchors = [];
  letterhead(doc, company);
  for (const raw of body.replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    const roles = [...line.matchAll(/\[\[signature:([a-z_]+)\]\]/g)].map((m) => m[1]);
    if (roles.length) {
      if (doc.y + SIGNATURE.block > BOTTOM) doc.addPage();
      const top = doc.y + 8;
      roles.slice(0, 2).forEach((role, i) => {
        const x = M + i * (WIDTH - SIGNATURE.width);
        const who = signers[role] ?? { name: '' };
        doc.font('regular').fontSize(9).fillColor('#555').text(role === 'company' ? `For ${company.name}` : 'Accepted by', x, top, { width: SIGNATURE.width });
        const y = top + 27; // room for a two-line company name, so both lines match
        anchors.push({ role, page: doc.bufferedPageRange().count - 1, x, y, width: 150, height: SIGNATURE.height - 10 });
        doc.strokeColor('#888').lineWidth(0.7).moveTo(x, y + SIGNATURE.height - 6).lineTo(x + SIGNATURE.width, y + SIGNATURE.height - 6).stroke();
        doc.font('bold').fillColor('#111').text(who.name || ' ', x, y + SIGNATURE.height - 3, { width: SIGNATURE.width });
        if (who.designation) doc.font('regular').text(who.designation, x, doc.y, { width: SIGNATURE.width });
      });
      doc.x = M;
      doc.y = top + SIGNATURE.block;
      doc.font('regular').fontSize(10.5);
    } else if (!line) doc.moveDown(0.55);
    else if (line === '---') {
      doc.strokeColor('#ccc').lineWidth(0.7).moveTo(M, doc.y + 4).lineTo(M + WIDTH, doc.y + 4).stroke();
      doc.moveDown(0.8);
    } else if (line.startsWith('# ')) {
      doc.font('bold').fontSize(15).text(line.slice(2), { width: WIDTH, align: 'center' }).font('regular').fontSize(10.5).moveDown(0.3);
    } else if (line.startsWith('## ')) {
      if (doc.y + 50 > BOTTOM) doc.addPage(); // keep a heading with its text
      doc.moveDown(0.3).font('bold').fontSize(11.5).text(line.slice(3), { width: WIDTH }).font('regular').fontSize(10.5).moveDown(0.15);
    } else if (/^[-•] /.test(line)) {
      const y = doc.y;
      doc.text('•', M + 8, y, { width: 10, lineBreak: false });
      doc.x = M + 22;
      doc.y = y;
      rich(doc, line.slice(2), { width: WIDTH - 22 });
      doc.x = M;
    } else rich(doc, line, { lineGap: 1.5 });
  }
  const count = footers(doc, reference || title);
  doc.end();
  return { buffer: await done, pages: Array.from({ length: count }, () => ({ width: PAGE.width, height: PAGE.height })), anchors };
}

const inr = (n) => `${n < 0 ? '-' : ''}₹${Math.abs(Number(n)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export async function renderPayslip({ company, month, entry, account }) {
  const label = new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const { doc, done } = create(`Payslip ${label}`, company);
  const { snapshot: s, calculation: c } = entry;
  letterhead(doc, company);
  doc.font('bold').fontSize(14).text(`Payslip for ${label}`, { align: 'center' }).moveDown(0.8).fontSize(9.5);
  const facts = [['Name', s.full_name], ['Employee ID', s.employee_code], ['Designation', s.designation], ['Department', s.department], ['Joining date', formatLong(s.joining_date)], ['Bank account', account ?? 'Not recorded'],
    ['Days employed', `${c.days.employed} of ${c.days.calendar}`], ['Unpaid days', String(c.days.unpaid)], ...(entry.paid_on ? [['Paid on', formatLong(entry.paid_on)], ['Reference', entry.payment_reference ?? '']] : [])];
  let y = doc.y;
  facts.forEach(([k, v], i) => {
    const x = M + (i % 2) * (WIDTH / 2);
    doc.font('regular').fillColor('#666').text(k, x, y, { width: 85 }).fillColor('#111').font('bold').text(v || ' ', x + 88, y, { width: WIDTH / 2 - 95 });
    if (i % 2 || i === facts.length - 1) y += 20;
  });
  y += 10;
  const row = (a, b, bold) => {
    if (y > BOTTOM - 20) {
      doc.addPage();
      y = M;
    }
    doc.font(bold ? 'bold' : 'regular').fillColor('#111').text(a, M + 6, y, { width: WIDTH - 130 });
    const next = doc.y;
    doc.text(b, M + WIDTH - 126, y, { width: 120, align: 'right' });
    y = Math.max(next, doc.y) + 5;
  };
  const block = (title, kind, total) => {
    const lines = c.lines.filter((l) => l.kind === kind);
    if (!lines.length) return;
    doc.rect(M, y - 3, WIDTH, 19).fill('#eef0fa');
    row(title, '', true);
    for (const l of lines) row(l.label, inr(l.amount));
    row(`Total ${title.toLowerCase()}`, inr(total), true);
    y += 8;
  };
  block('Earnings', 'earning', entry.gross);
  block('Deductions', 'deduction', entry.deductions);
  block('Reimbursements', 'reimbursement', c.reimbursements);
  doc.rect(M, y - 3, WIDTH, 24).fill('#1f2a5c');
  doc.fillColor('#fff').font('bold').fontSize(11).text('Net pay', M + 6, y + 1).text(inr(entry.net), M + WIDTH - 156, y + 1, { width: 150, align: 'right' });
  footers(doc, 'Computer-generated payslip; no signature is needed');
  doc.end();
  return done;
}

/** A simple landscape table, for report exports. */
export async function renderTable({ company, title, columns, rows }) {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36, bufferPages: true, info: { Title: title } });
  doc.registerFont('regular', FONTS.regular).registerFont('bold', FONTS.bold);
  const done = new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', (c) => chunks.push(c)).on('end', () => resolve(Buffer.concat(chunks))).on('error', reject);
  });
  const width = PAGE.height - 72;
  const col = width / columns.length;
  doc.font('bold').fontSize(13).text(title).font('regular').fontSize(8).fillColor('#666').text(company.name).moveDown(0.8);
  let y = doc.y;
  const line = (cells, bold) => {
    doc.font(bold ? 'bold' : 'regular').fontSize(8).fillColor('#111');
    const height = Math.max(...cells.map((t) => doc.heightOfString(t || ' ', { width: col - 6 }))) + 5;
    if (y + height > PAGE.width - 40) {
      doc.addPage();
      y = 36;
    }
    cells.forEach((t, i) => doc.text(t || ' ', 36 + i * col, y, { width: col - 6 }));
    y += height;
    doc.strokeColor('#ddd').lineWidth(0.5).moveTo(36, y - 3).lineTo(36 + width, y - 3).stroke();
  };
  line(columns.map((c) => c.label), true);
  for (const r of rows) line(columns.map((c) => (r[c.key] instanceof Date ? r[c.key].toISOString().slice(0, 10) : String(r[c.key] ?? ''))));
  doc.end();
  return done;
}
