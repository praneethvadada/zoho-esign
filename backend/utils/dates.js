/** Calendar dates are 'YYYY-MM-DD' strings throughout; "today" follows the company's time zone. */
const TIME_ZONE = process.env.APP_TIME_ZONE || 'Asia/Kolkata';

export const today = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
export const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
export const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
/** ISO weekday: 1 = Monday … 7 = Sunday. */
export const weekday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
export const monthOf = (date) => date.slice(0, 7);
export const monthStart = (month) => `${month}-01`;
export function monthEnd(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
export function addMonths(date, months) {
  const [y, m, d] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + months, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}
export function dateRange(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
export const maxDate = (...dates) => dates.filter(Boolean).sort().at(-1);
export const minDate = (...dates) => dates.filter(Boolean).sort()[0];
export const formatLong = (date) => (date ? new Date(`${String(date).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '');
export const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
