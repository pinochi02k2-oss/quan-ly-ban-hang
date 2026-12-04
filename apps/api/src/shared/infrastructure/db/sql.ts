import type { ZodType } from 'zod';
import type { Tx } from '../../application/transaction';
import { pgClient } from './db';

/**
 * Typed query helpers. Every row is validated with a Zod schema, so repository results are never `any`.
 * Note: pg returns numeric/bigint as strings and timestamptz as Date.
 */
export async function queryMany<T>(tx: Tx, schema: ZodType<T>, text: string, params: unknown[] = []): Promise<T[]> {
  const res = await pgClient(tx).query<Record<string, unknown>>(text, params);
  return res.rows.map((row) => schema.parse(row));
}

export async function queryOne<T>(tx: Tx, schema: ZodType<T>, text: string, params: unknown[] = []): Promise<T | undefined> {
  const rows = await queryMany(tx, schema, text, params);
  return rows[0];
}

/** Statement without a result set; returns the affected row count. */
export async function execute(tx: Tx, text: string, params: unknown[] = []): Promise<number> {
  const res = await pgClient(tx).query(text, params);
  return res.rowCount ?? 0;
}
