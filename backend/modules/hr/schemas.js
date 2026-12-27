import { z } from 'zod';
import { isDate } from '../../utils/dates.js';

/** Shared request-field schemas. Empty strings from forms mean "not set". */
const blank = (schema) => z.preprocess((v) => (v === '' ? null : v), schema);
export const id = z.coerce.number().int().positive();
export const optId = blank(z.coerce.number().int().positive().nullish());
export const date = z.string().refine(isDate, 'Enter a valid date');
export const optDate = blank(date.nullish());
export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Enter a valid month');
export const text = (max = 1000) => z.string().trim().min(1, 'Required').max(max);
export const optText = (max = 1000) => blank(z.string().trim().max(max).nullish());
export const money = z.coerce.number().min(0, 'Cannot be negative').max(99_999_999).multipleOf(0.01, 'Use at most two decimals');
export const optMoney = blank(money.nullish());
export const optTime = blank(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'Enter a valid time').nullish());
export const weekdays = z.array(z.coerce.number().int().min(1).max(7)).min(1, 'Choose at least one day').transform((d) => [...new Set(d)].sort());
export const phone = z.string().trim().regex(/^\+?[0-9 ()-]{7,20}$/, 'Enter a valid phone number');
export const email = z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address').max(255));
export const optInt = (min, max) => blank(z.coerce.number().int().min(min).max(max).nullish());
export const paging = { page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(25) };
export const endAfterStart = (a, b) => [(v) => !v[a] || !v[b] || v[b] >= v[a], { path: [b], message: 'Must not be before the start' }];
