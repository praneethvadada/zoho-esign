import { z } from 'zod';
import { text, weekdays } from './schemas.js';

/** Rules for an employment category. An employee can override any of them. */
export const policySchema = z.object({
  working_hours: z.coerce.number().min(0.5).max(24).default(8),
  work_days: weekdays.default([1, 2, 3, 4, 5]),
  probation_days: z.coerce.number().int().min(0).max(1000).default(0),
  notice_days: z.coerce.number().int().min(0).max(365).default(0),
  extension_allowed: z.boolean().default(true),
  attendance_required: z.boolean().default(true),
  /** What one unpaid day costs: monthly amount ÷ this. */
  payroll_divisor: z.enum(['calendar_days', 'working_days', 'fixed']).default('calendar_days'),
  payroll_fixed_days: z.coerce.number().min(1).max(31).default(30),
  timesheet_required: z.boolean().default(true),
  timesheet_frequency: z.enum(['daily', 'weekly']).default('daily'),
  timesheet_hours: z.coerce.number().min(0).max(24).default(8),
  timesheet_deadline_days: z.coerce.number().int().min(0).max(31).default(1),
  timesheet_correction_days: z.coerce.number().int().min(0).max(60).default(7),
  timesheet_needs_attachment: z.boolean().default(false),
  timesheet_needs_times: z.boolean().default(false),
  /** Leave quota per year by leave type code; anything not listed uses the leave type's own quota. */
  leave_quotas: z.record(z.string(), z.coerce.number().min(0).max(366)).default({}),
  joining_tasks: z.array(text(200)).max(50).default([]),
  /** Document type codes HR should prepare when someone joins. */
  joining_documents: z.array(z.string().max(60)).max(30).default([]),
});
export const policyOverrideSchema = z.object(Object.fromEntries(Object.entries(policySchema.shape).map(([k, s]) => [k, s.unwrap().optional()]))).strict();

export const effectivePolicy = (category, employee) => policySchema.parse({ ...(category?.policies ?? {}), ...(employee?.policy_overrides ?? {}) });
