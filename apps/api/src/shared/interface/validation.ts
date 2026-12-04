import type { ZodType } from 'zod';
import { invalid } from '../application/errors';

/** Validates untrusted input at the HTTP boundary; failures become 400 VALIDATION_FAILED. */
export function parseInput<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw invalid('VALIDATION_FAILED', {
      issues: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return result.data;
}
