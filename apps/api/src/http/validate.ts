import type { z } from 'zod';
import { HttpError } from './errors';

/** Parses a request body or throws 400 `invalid_body` with one message per field. */
export function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const result = schema.safeParse(body ?? {});
  if (result.success) return result.data;
  const fields: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const key = issue.path.join('.') || '_';
    fields[key] ??= issue.message;
  }
  throw new HttpError(400, 'invalid_body', 'Check the highlighted fields.', { fields });
}
