import { z } from 'zod';

/** Validate and coerce req[source] with a zod schema; the parsed value replaces the original. */
export function validate(schema, source = 'body') {
  return (req, _res, next) => {
    const parsed = schema.parse(req[source] ?? {});
    if (source === 'query') {
      // req.query is a getter in Express 5; keep parsed values on a separate property.
      req.validatedQuery = parsed;
    } else {
      req[source] = parsed;
    }
    next();
  };
}

export const idParam = z.object({ id: z.coerce.number().int().positive() });
