import { z } from 'zod';

/** Plain wording for the built-in checks, since people read these next to the field. A schema's own message wins. */
z.config({
  customError: (issue) => {
    if (issue.code === 'invalid_type' && (issue.input === undefined || issue.input === null || Number.isNaN(issue.input))) return 'Please fill this in';
    if (issue.code === 'invalid_type') return `This should be a ${issue.expected === 'string' ? 'text' : issue.expected}`;
    if (issue.code === 'invalid_value') return 'Choose one of the options';
    if (issue.code === 'too_small' && issue.origin === 'array') return `Choose at least ${issue.minimum}`;
    if (issue.code === 'too_small' && issue.origin === 'string') return issue.minimum === 1 ? 'Please fill this in' : `Use at least ${issue.minimum} characters`;
    if (issue.code === 'too_big' && issue.origin === 'string') return `Use at most ${issue.maximum} characters`;
    if (issue.code === 'too_small') return issue.inclusive ? `Must be ${issue.minimum} or more` : `Must be more than ${issue.minimum}`;
    if (issue.code === 'too_big') return `Must be ${issue.maximum} or less`;
    return undefined;
  },
});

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
