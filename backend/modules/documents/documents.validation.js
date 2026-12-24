import { z } from 'zod';
import { DOCUMENT_STATUSES } from '../../models/Document.js';

const optionalText = (max) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v === '' ? undefined : v));

export const documentMetadataSchema = z.object({
  document_name: z.string().trim().min(1, 'Document name is required').max(255),
  description: optionalText(2000),
  category: optionalText(100),
});

/** Multipart text fields arrive as strings; "metadata" is a JSON array aligned with the files. */
export const uploadBodySchema = z.object({
  metadata: z
    .string()
    .optional()
    .transform((raw, ctx) => {
      if (!raw) return [];
      try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        ctx.addIssue({ code: 'custom', message: 'metadata must be valid JSON' });
        return z.NEVER;
      }
    }),
  document_name: optionalText(255),
  description: optionalText(2000),
  category: optionalText(100),
});

export const updateDocumentSchema = z
  .object({
    document_name: z.string().trim().min(1).max(255).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    category: z.string().trim().max(100).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const listQuerySchema = z.object({
  search: z.string().trim().max(200).optional(),
  status: z.enum([...DOCUMENT_STATUSES, 'sent']).optional().or(z.literal('').transform(() => undefined)),
  category: z.string().trim().max(100).optional().or(z.literal('').transform(() => undefined)),
  environment: z.enum(['sandbox', 'production']).optional().or(z.literal('').transform(() => undefined)),
  sort: z.enum(['id', 'document_name', 'created_at', 'updated_at', 'document_status', 'signer_count']).default('updated_at'),
  order: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(10),
});

export const recallSchema = z.object({ reason: z.string().trim().max(500).optional() });
