import { z } from 'zod';
import type { KeysetPosition } from '../application/keyset';

const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The shape alone lets 2026-02-30 or 25:00 through, which PostgreSQL would refuse with a 500: the date must exist. */
const isRealInstant = (at: string): boolean => {
  const d = new Date(`${at.slice(0, 23)}Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 19) === at.slice(0, 19);
};

/** The opaque cursor of a keyset list (base64url of the position); clients pass it back as it is. */
export const encodeCursor = (p: KeysetPosition | null): string | null => (p ? Buffer.from(`${p.at}|${p.id}`, 'utf8').toString('base64url') : null);

/** The `cursor` query parameter: a cursor this API returned, or 400 VALIDATION_FAILED. */
export const cursorParam = z
  .string()
  .max(120)
  .regex(/^[A-Za-z0-9_-]+$/)
  .transform((s, ctx): KeysetPosition => {
    const [at, id, ...rest] = Buffer.from(s, 'base64url').toString('utf8').split('|');
    if (rest.length > 0 || !at || !id || !AT.test(at) || !ID.test(id) || !isRealInstant(at)) {
      ctx.addIssue({ code: 'custom', message: 'not a cursor of this list' });
      return z.NEVER;
    }
    return { at, id };
  });
