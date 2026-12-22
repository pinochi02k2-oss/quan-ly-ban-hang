/**
 * Migration 0056 (Phase 12, 11.C, ADR-016 D3.4), source level: no database. The restated payment_transactions_guard
 * keeps the body of 0015 word for word and adds only the D3 check and the pinned search_path (STEP_11C_PLAN.md D-3).
 * The behaviour is tested against a database in payments.test.ts (SOD-R06).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS = join(__dirname, '../../../packages/db/migrations');
const read = (name: string) => readFileSync(join(MIGRATIONS, name), 'utf8').replace(/\r\n/g, '\n');

/** The header (up to "AS $$") and the body (between the dollar quotes) of the guard's definition in `sql`. */
function guard(sql: string): { header: string; body: string } {
  const m = /(CREATE (?:OR REPLACE )?FUNCTION payment_transactions_guard\(\)[^$]*?AS) \$\$\n([\s\S]*?)\$\$;/.exec(sql);
  if (!m) throw new Error('payment_transactions_guard not found');
  return { header: m[1]!, body: m[2]! };
}

const D3_BLOCK = `  -- D3 (11.C): whoever recorded a transaction never rejects it.
  IF NEW.status = 'REJECTED' AND OLD.status <> 'REJECTED' AND public.app_current_user() = OLD.recorded_by THEN
    RAISE EXCEPTION 'D3: the recorder of a payment cannot reject it' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
`;

describe('migration 0056: payment_transactions_guard with the D3 backstop (source level)', () => {
  const original = guard(read('0015_payments.sql'));
  const sql = read('0056_payment_reject_sod.sql');
  const restated = guard(sql);

  it('SOD-R06 the body is the body of 0015 plus exactly the D3 block, placed before RETURN NEW', () => {
    expect(restated.body.split(D3_BLOCK)).toHaveLength(2);
    expect(restated.body.replace(D3_BLOCK, '')).toBe(original.body);
    expect(restated.body.indexOf(D3_BLOCK)).toBe(restated.body.indexOf('  RETURN NEW;') - D3_BLOCK.length);
  });

  it('SOD-R06 the header only gains OR REPLACE and the pinned search_path, and stays SECURITY INVOKER', () => {
    expect(original.header).toBe('CREATE FUNCTION payment_transactions_guard() RETURNS trigger LANGUAGE plpgsql AS');
    expect(restated.header).toBe('CREATE OR REPLACE FUNCTION payment_transactions_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS');
  });

  it('SOD-R06 the file defines nothing else and changes no grant or trigger binding', () => {
    const statements = sql
      .split('\n')
      .filter((l) => !l.startsWith('--'))
      .join('\n')
      .replace(/\$\$[\s\S]*?\$\$/g, '$$$$')
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s !== '');
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(/^CREATE OR REPLACE FUNCTION payment_transactions_guard\(\)/);
    expect(statements[0]).not.toMatch(/\b(GRANT|REVOKE|TRIGGER ON|DROP|ALTER)\b/i);
  });
});
