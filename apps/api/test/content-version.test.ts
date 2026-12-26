import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminPool, appPool } from './support/harness';
import { lockProbe } from './support/locks';
import { createWorld, type World } from './support/world';

/**
 * The database counts how often the content of an order has changed (0063; ADR-016 §3.1, R-02, O-02, O-04), statement by
 * statement, as the application's role. What each use case does to the counters is in order-write-paths.test.ts, the migration
 * of older data in migration-0063.test.ts.
 */

/** What a snapshot freezes. The status is content only where it becomes CANCELLED (or stops being it). */
const CONTENT = {
  orders: ['notes', 'order_discount', 'ship_address_enc', 'ship_address_id', 'ship_phone_hmac', 'ship_province_code', 'ship_ward_code', 'shipping_fee', 'status'],
  order_items: ['line_discount', 'product_name', 'quantity', 'sku', 'status', 'unit_price', 'variant_id'],
};
/** The rest. A new column belongs in one of the two lists; content also belongs in the trigger, and in the snapshot. */
const NOT_CONTENT = {
  orders: [
    'cancel_reason',
    'cancelled_at',
    'content_tx',
    'content_version',
    'created_at',
    'created_by',
    'customer_id',
    'exception_codes',
    'id',
    'livestream_id',
    'source',
    'source_ref',
    'tenant_id',
    'updated_at',
    'version',
  ],
  order_items: ['content_tx', 'created_at', 'id', 'order_id', 'source_comment_id', 'tenant_id', 'updated_at'],
};
/** The columns the application may change. Whoever adds one here needs a path that changes it. */
const WRITABLE = {
  orders: [
    'cancel_reason',
    'cancelled_at',
    'notes',
    'order_discount',
    'ship_address_enc',
    'ship_address_id',
    'ship_phone_hmac',
    'ship_province_code',
    'ship_ward_code',
    'shipping_fee',
    'status',
    'updated_at',
    'version',
  ],
  order_items: ['line_discount', 'quantity', 'status', 'updated_at'],
};

const LINE = "INSERT INTO order_items (tenant_id, order_id, variant_id, sku, product_name, quantity, unit_price) VALUES ($1, $2, $3, 'AO', 'Áo', 1, 100000) RETURNING id";
const MORE = 'UPDATE order_items SET quantity = quantity + 1, updated_at = now() WHERE id = $1';
const BUMP = 'UPDATE orders SET version = version + 1, updated_at = now() WHERE id = $1';
const CANCEL = "UPDATE orders SET status = 'CANCELLED', cancelled_at = now(), version = version + 1 WHERE id = $1";

describe('the database counts the content of an order (11.D step 3: CV-01, 02, 05, 06, 11 to 15, 17 to 20, 22)', { timeout: 60_000 }, () => {
  const admin: pg.Pool = adminPool();
  const app: pg.Pool = appPool();
  const { holding, waitsFor } = lockProbe(admin);
  let world: World;
  let t: string;
  let customer: string;
  let product: string;
  let variant: string;
  let addressId: string;

  const one = async (sql: string, p: unknown[]) => (await admin.query<{ id: string }>(`${sql} RETURNING id`, p)).rows[0]!.id;
  beforeAll(async () => {
    world = await createWorld(admin, 'cv');
    t = world.a.id;
    customer = await one("INSERT INTO customers (tenant_id, display_name) VALUES ($1, 'Khách')", [t]);
    product = await one("INSERT INTO products (tenant_id, name) VALUES ($1, 'Áo')", [t]);
    variant = await one("INSERT INTO product_variants (tenant_id, product_id, sku, price, sellable_qty) VALUES ($1, $2, 'AO', 100000, 1000)", [t, product]);
    addressId = await one(
      "INSERT INTO customer_addresses (tenant_id, customer_id, recipient_name, phone_enc, phone_hmac, province_code, ward_code, line_enc) VALUES ($1, $2, 'Khách', 'v1.x.y.z', repeat('0', 64), '01', '00004', 'v1.x.y.z')",
      [t, customer],
    );
  });
  afterAll(async () => {
    await app.end();
    await admin.end();
  });

  type Q = (sql: string, params?: unknown[]) => Promise<pg.QueryResult>;
  /** One transaction as the application's role, in this shop. */
  const tx = async <T>(fn: (q: Q) => Promise<T>, tenant = t): Promise<T> => {
    const c = await app.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
      const r = await fn((sql, params) => c.query(sql, params));
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  };
  /** The SQLSTATE something ends with, or 'ok'. */
  const end = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string; message: string }) => e.code ?? e.message);
  const row = async (id: string) => (await admin.query<Record<string, unknown>>('SELECT * FROM orders WHERE id = $1', [id])).rows[0]!;
  /** The counter of the content, and the version. */
  const counters = async (id: string): Promise<[number, number]> => {
    const r = await row(id);
    return [r.content_version as number, r.version as number];
  };
  /** An order with lines, as CreateOrder stores it: no version bump, so both counters are 1. */
  const order = async (lines = 2) => {
    const id = randomUUID();
    const items = await tx(async (q) => {
      await q(
        `INSERT INTO orders (tenant_id, id, customer_id, source, notes, ship_address_id, ship_address_enc, ship_province_code, ship_ward_code, ship_phone_hmac)
         VALUES ($1, $2, $3, 'MANUAL', 'gọi trước', $4, 'v2.k1.a.b.c', '01', '00004', repeat('1', 64))`,
        [t, id, customer, addressId],
      );
      const ids: string[] = [];
      for (let i = 0; i < lines; i++) ids.push(((await q(LINE, [t, id, variant])).rows[0] as { id: string }).id);
      return ids;
    });
    return { id, items };
  };

  it('CV-05 every column of an order and of a line is known to be content or not', async () => {
    for (const table of ['orders', 'order_items'] as const) {
      const columns = (await admin.query<{ c: string }>("SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1", [table])).rows.map((r) => r.c);
      expect(columns.sort(), table).toEqual([...CONTENT[table], ...NOT_CONTENT[table]].sort());
    }
  });

  it('CV-01 / CV-05 each content column of an order raises the counter by one, whoever writes it; no other column does', async () => {
    const other = await one("INSERT INTO customers (tenant_id, display_name) VALUES ($1, 'Khách khác')", [t]);
    const social = await one("INSERT INTO social_accounts (tenant_id, platform, external_id, display_name, is_simulated) VALUES ($1, 'MANUAL', $2, 'Trang', false)", [t, randomUUID()]);
    const live = await one("INSERT INTO livestreams (tenant_id, social_account_id, title) VALUES ($1, $2, 'Live')", [t, social]);
    const content: Record<string, unknown> = {
      notes: 'giao tối',
      order_discount: '5000',
      ship_address_enc: 'v2.k1.d.e.f',
      ship_address_id: null,
      ship_phone_hmac: '2'.repeat(64),
      ship_province_code: '79',
      ship_ward_code: '26734',
      shipping_fee: '30000',
      status: 'CANCELLED',
    };
    const rest: Record<string, unknown> = {
      cancel_reason: 'đổi ý',
      cancelled_at: new Date(),
      content_tx: '1',
      content_version: 99,
      created_at: new Date(0),
      created_by: world.a.owner.id,
      customer_id: other,
      exception_codes: ['STOCK_CONFLICT'],
      livestream_id: live,
      source: 'COMMENT',
      source_ref: randomUUID(),
      status: 'CONFIRMED',
      updated_at: new Date(0),
    };
    expect(Object.keys(content).sort()).toEqual(CONTENT.orders);
    expect(Object.keys(rest).sort()).toEqual([...NOT_CONTENT.orders.filter((c) => !['id', 'tenant_id', 'version'].includes(c)), 'status'].sort());
    for (const [change, by] of [
      [content, 1],
      [rest, 0],
    ] as const) {
      for (const [column, value] of Object.entries(change)) {
        const { id } = await order(1);
        if (column === 'cancelled_at') await tx((q) => q(CANCEL, [id])); // only a cancelled order has one
        const [c, v] = await counters(id);
        const more = column === 'source' ? ', source_ref = gen_random_uuid()' : ''; // only an order made by hand goes without one
        const sql = value === 'CANCELLED' ? CANCEL : `UPDATE orders SET ${column} = $2${more}, version = version + 1 WHERE id = $1`;
        const params = value === 'CANCELLED' ? [id] : [id, value];
        if (WRITABLE.orders.includes(column)) await tx((q) => q(sql, params));
        else await admin.query(sql, params);
        expect([column, value, ...(await counters(id))]).toEqual([column, value, c + by, v + 1]);
      }
    }
    // Emptied, or opened again after the cancellation (no path does that): content as well.
    const { id } = await order();
    await tx((q) => q('UPDATE orders SET notes = NULL, version = version + 1 WHERE id = $1', [id]));
    await tx((q) => q(CANCEL, [id]));
    await tx((q) => q("UPDATE orders SET status = 'DRAFT', cancelled_at = NULL, version = version + 1 WHERE id = $1", [id]));
    expect(await counters(id)).toEqual([4, 4]);
  });

  it('CV-01 / CV-05 each content column of a line counts, and so does a new line; a line that is only touched does not', async () => {
    const second = await one("INSERT INTO product_variants (tenant_id, product_id, sku, price, sellable_qty) VALUES ($1, $2, 'AO-2', 100000, 1000)", [t, product]);
    const change: Record<string, unknown> = { line_discount: '1000', product_name: 'Áo mới', quantity: 2, sku: 'AO-MOI', status: 'WAITLISTED', unit_price: '90000', variant_id: second };
    expect(Object.keys(change).sort()).toEqual(CONTENT.order_items);
    const { id, items } = await order();
    let n = 1;
    const line = async (sql: string, params: unknown[], as: 'app' | 'admin') => {
      if (as === 'app') {
        await tx(async (q) => {
          await q(sql, params);
          await q(BUMP, [id]);
        });
      } else {
        const c = await admin.connect();
        try {
          await c.query('BEGIN');
          await c.query(sql, params);
          await c.query(BUMP, [id]);
          await c.query('COMMIT');
        } finally {
          c.release();
        }
      }
    };
    for (const [column, value] of [...Object.entries(change), ['status', 'REMOVED'] as const]) {
      await line(`UPDATE order_items SET ${column} = $2 WHERE id = $1`, [items[0], value], WRITABLE.order_items.includes(column) ? 'app' : 'admin');
      n++;
      expect([column, value, ...(await counters(id))]).toEqual([column, value, n, n]);
    }
    await line(LINE, [t, id, variant], 'app');
    expect(await counters(id)).toEqual([n + 1, n + 1]);
    await line('UPDATE order_items SET updated_at = now(), quantity = quantity WHERE order_id = $1', [id], 'app');
    expect(await counters(id)).toEqual([n + 1, n + 2]);
  });

  it('CV-02 a confirmation raises the version and leaves the content; so does a change to the same values', async () => {
    const { id } = await order();
    await tx((q) => q("UPDATE orders SET status = 'CONFIRMED', version = version + 1 WHERE id = $1", [id]));
    await tx((q) => q('UPDATE orders SET notes = notes, shipping_fee = shipping_fee, version = version + 1 WHERE id = $1', [id]));
    await tx((q) => q('UPDATE orders SET updated_at = now() WHERE id = $1', [id]));
    expect(await counters(id)).toEqual([1, 3]);
  });

  it('CV-11 the changes of one transaction count once, however many they are; two transactions count twice', async () => {
    const { id, items } = await order(3);
    await tx(async (q) => {
      await q(LINE, [t, id, variant]);
      await q(BUMP, [id]);
      await q('UPDATE order_items SET quantity = quantity + 1 WHERE order_id = $1', [id]);
      await q("UPDATE orders SET notes = 'x', shipping_fee = 1000, version = version + 1 WHERE id = $1", [id]);
      await q(MORE, [items[0]]);
      await q(CANCEL, [id]);
    });
    expect(await counters(id)).toEqual([2, 4]);
    await tx((q) => q("UPDATE orders SET notes = 'y', version = version + 1 WHERE id = $1", [id]));
    expect(await counters(id)).toEqual([3, 5]);
  });

  it('CV-11 a line counts for its own order, not for another one that the same transaction changes', async () => {
    const { id, items } = await order();
    const other = await order();
    await tx(async (q) => {
      await q(MORE, [items[0]]);
      await q(BUMP, [id]);
      await q("UPDATE orders SET status = 'CONFIRMED', version = version + 1 WHERE id = $1", [other.id]);
    });
    expect([await counters(id), await counters(other.id)]).toEqual([
      [2, 2],
      [1, 2],
    ]);
  });

  it('CV-06 a change that is undone has counted: twice in two transactions, once in one', async () => {
    const { id } = await order();
    const note = 'UPDATE orders SET notes = $2, version = version + 1 WHERE id = $1';
    for (const notes of ['khác', 'gọi trước']) await tx((q) => q(note, [id, notes]));
    expect(await counters(id)).toEqual([3, 3]);
    await tx(async (q) => {
      for (const notes of ['khác', 'gọi trước']) await q(note, [id, notes]);
    });
    expect(await counters(id)).toEqual([4, 5]);
  });

  it('CV-11 what a savepoint takes back does not count, and what follows it does', async () => {
    const { id, items } = await order();
    await tx(async (q) => {
      await q('SAVEPOINT a');
      await q("UPDATE orders SET notes = 'bỏ', version = version + 1 WHERE id = $1", [id]);
      await q(LINE, [t, id, variant]);
      await q('ROLLBACK TO a');
      await q("UPDATE orders SET status = 'CONFIRMED', version = version + 1 WHERE id = $1", [id]);
    });
    expect(await counters(id), 'only the confirmation is left').toEqual([1, 2]);
    await tx(async (q) => {
      await q('SAVEPOINT a');
      await q("UPDATE orders SET notes = 'bỏ', version = version + 1 WHERE id = $1", [id]);
      await q('ROLLBACK TO a');
      await q(MORE, [items[0]]);
      await q('SAVEPOINT b');
      await q(BUMP, [id]);
      await q('RELEASE b');
    });
    expect(await counters(id)).toEqual([2, 3]);
  });

  it('CV-13 the application changes only the columns its paths change, and nobody sets the counters', async () => {
    for (const table of ['orders', 'order_items'] as const) {
      const may = await admin.query<{ c: string }>(
        "SELECT a.attname AS c FROM pg_attribute a WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege('lsc_app', a.attrelid, a.attnum, 'UPDATE') ORDER BY 1",
        [table],
      );
      expect(may.rows.map((r) => r.c), table).toEqual(WRITABLE[table]);
      expect((await admin.query("SELECT has_table_privilege('lsc_app', $1, 'DELETE') AS d, has_table_privilege('lsc_app', $1, 'TRUNCATE') AS t", [table])).rows[0], table).toEqual({ d: false, t: false });
    }
    const { id, items } = await order();
    expect(await end(tx((q) => q('UPDATE orders SET content_version = 99, version = version + 1 WHERE id = $1', [id])))).toBe('42501');
    // The owner of the tables may write them, and the triggers put the right value back.
    const before = await row(id);
    await admin.query("UPDATE orders SET content_version = 99, content_tx = '1' WHERE id = $1", [id]);
    expect(await row(id)).toEqual(before);
    const lineTx = async () => (await admin.query<{ x: string }>('SELECT content_tx AS x FROM order_items WHERE id = $1', [items[0]])).rows[0]!.x;
    const kept = await lineTx();
    await admin.query("UPDATE order_items SET content_tx = '1' WHERE id = $1", [items[0]]);
    expect(await lineTx()).toBe(kept);
    // An order that starts with a higher version starts with the same number of changes, whatever the statement says.
    const later = randomUUID();
    await tx((q) => q("INSERT INTO orders (tenant_id, id, customer_id, source, version, content_version, content_tx) VALUES ($1, $2, $3, 'MANUAL', 4, 99, '1')", [t, later, customer]));
    expect(await counters(later)).toEqual([4, 4]);
  });

  it('CV-15 content that changes without a higher version is refused, and a version never goes down; for the owner of the table too', async () => {
    const { id, items } = await order();
    for (const set of [
      "notes = 'x'",
      "ship_address_enc = 'v2.k1.x.y.z', ship_phone_hmac = NULL",
      "ship_address_enc = 'v2.k9.x.y.z'", // another key, but not through orders_reseal_address
      "status = 'CANCELLED', cancelled_at = now()",
      "notes = 'x', version = version - 1",
      'version = version - 1',
    ]) {
      const sql = `UPDATE orders SET ${set} WHERE id = $1`;
      expect(await end(tx((q) => q(sql, [id]))), set).toBe('23000');
      expect(await end(admin.query(sql, [id])), set).toBe('23000');
    }
    // Up for the line and down again: else a line would change and leave the version as it was.
    const upAndDown = tx(async (q) => {
      await q(MORE, [items[0]]);
      await q(BUMP, [id]);
      await q('UPDATE orders SET version = version - 1 WHERE id = $1', [id]);
    });
    expect(await end(upAndDown)).toBe('23000');
    expect(await counters(id)).toEqual([1, 1]);
  });

  it('CV-12 / CV-17 a line cannot change without the version of its order; the line first and the version after it, as every path does, commits', async () => {
    const { id, items } = await order();
    const steps = (...sql: [string, unknown[]][]) =>
      end(
        tx(async (q) => {
          for (const [s, p] of sql) await q(s, p);
        }),
      );
    const change: [string, unknown[]] = [MORE, [items[0]]];
    const bump: [string, unknown[]] = [BUMP, [id]];
    expect(await steps(change)).toBe('23000');
    expect(await steps([LINE, [t, id, variant]])).toBe('23000');
    expect(await steps(change, ["UPDATE orders SET updated_at = now() WHERE id = $1", [id]])).toBe('23000');
    expect(await steps(bump, change), 'the version first: refused, no path does it').toBe('23000');
    expect(await counters(id)).toEqual([1, 1]);
    expect(await steps(change, bump)).toBe('ok');
    expect(await counters(id)).toEqual([2, 2]);
    // Another line after the version, in the same transaction: the order has been counted already.
    expect(await steps(change, bump, [MORE, [items[1]]])).toBe('ok');
    expect(await steps(change, bump, [MORE, [items[1]]], bump)).toBe('ok');
    expect(await counters(id)).toEqual([4, 5]);
  });

  it('CV-18 the check at the commit cannot be avoided: neither made earlier nor by another shop set before the commit', async () => {
    const { id, items } = await order();
    const early = 'SET CONSTRAINTS ALL IMMEDIATE';
    expect(await end(tx(async (q) => (await q(early), await q(MORE, [items[0]]), await q(BUMP, [id]))))).toBe('23000');
    expect(await end(tx(async (q) => (await q(MORE, [items[0]]), await q(early))))).toBe('23000');
    for (const later of [world.b.id, '']) {
      const sql = "SELECT set_config('app.tenant_id', $1, true)";
      expect(await end(tx(async (q) => (await q(MORE, [items[0]]), await q(sql, [later])))), later).toBe('23000');
      // Refused as well when the version was raised: the check cannot see that.
      expect(await end(tx(async (q) => (await q(MORE, [items[0]]), await q(BUMP, [id]), await q(sql, [later])))), later).toBe('23000');
    }
    expect(await counters(id)).toEqual([1, 1]);
  });

  it('CV-14 a line stays with its order, and the order of another shop is out of reach', async () => {
    const { id, items } = await order();
    const other = await order();
    expect(await end(tx((q) => q('UPDATE order_items SET order_id = $2 WHERE id = $1', [items[0], other.id])))).toBe('42501');
    expect(await end(admin.query('UPDATE order_items SET order_id = $2 WHERE id = $1', [items[0], other.id]))).toBe('23000');
    const theirs = world.bEntities.order[0]!;
    const before = await row(theirs);
    expect(await end(tx((q) => q(LINE, [t, theirs, variant]))), 'their order, under this shop').toBe('23503');
    expect(await end(tx((q) => q(LINE, [world.b.id, theirs, variant]))), 'under their shop').toBe('42501');
    expect((await tx((q) => q('UPDATE order_items SET quantity = quantity + 1 WHERE order_id = $1', [theirs]))).rowCount).toBe(0);
    expect(await row(theirs)).toEqual(before);
    expect(await counters(id)).toEqual([1, 1]);
  });

  it('CV-19 a line takes its order before it is written, and never waits for it, whatever lock another transaction has', async () => {
    const { id, items } = await order();
    await tx(async (q) => {
      await q('UPDATE order_items SET updated_at = now() WHERE id = $1', [items[0]]);
      expect(await end(admin.query('SELECT 1 FROM orders WHERE id = $1 FOR KEY SHARE NOWAIT', [id])), 'nobody had it: now this transaction has').toBe('55P03');
    });
    for (const strength of ['UPDATE', 'NO KEY UPDATE', 'SHARE', 'KEY SHARE']) {
      const c = await admin.connect();
      try {
        await c.query('BEGIN');
        await c.query(`SELECT 1 FROM orders WHERE id = $1 FOR ${strength}`, [id]);
        const write = (sql: string, p: unknown[]) => end(tx(async (q) => (await q("SET LOCAL statement_timeout = '5s'"), await q(sql, p)))); // 57014 if it waited
        expect(await write(LINE, [t, id, variant]), strength).toBe('55P03');
        expect(await write(MORE, [items[0]]), strength).toBe('55P03');
      } finally {
        await c.query('ROLLBACK');
        c.release();
      }
    }
  });

  it('CV-19 whoever has the order goes on at once, also when somebody waits for it; the one who waited counts from what the first has left', async () => {
    const { id, items } = await order();
    let second!: Promise<unknown>;
    await holding('SELECT 1 FROM orders WHERE id', id, async (holder, c) => {
      second = tx((q) => q("UPDATE orders SET notes = 'hai', version = version + 1 WHERE id = $1", [id]));
      await waitsFor(holder);
      await c.query(LINE, [t, id, variant]);
      await c.query(MORE, [items[0]]);
      await c.query(BUMP, [id]);
    });
    await second;
    expect(await counters(id)).toEqual([3, 3]);
  });

  it('CV-22 a line change does not make the order wait for its livestream: no trigger writes to the order', async () => {
    const social = await one("INSERT INTO social_accounts (tenant_id, platform, external_id, display_name, is_simulated) VALUES ($1, 'MANUAL', $2, 'Trang', false)", [t, randomUUID()]);
    const live = await one("INSERT INTO livestreams (tenant_id, social_account_id, title) VALUES ($1, $2, 'Live')", [t, social]);
    const { id, items } = await order();
    await admin.query('UPDATE orders SET livestream_id = $2 WHERE id = $1', [id, live]);
    // As a consolidation has it, which waits for the order next.
    await holding('SELECT 1 FROM livestreams WHERE id', live, async () => {
      const change = tx(async (q) => {
        await q("SET LOCAL lock_timeout = '2s'");
        await q('SELECT 1 FROM orders WHERE id = $1 FOR UPDATE', [id]);
        await q(MORE, [items[0]]);
        await q(BUMP, [id]);
      });
      expect(await end(change)).toBe('ok');
    });
    expect(await counters(id)).toEqual([2, 2]);
  });

  describe('the key rotation', () => {
    const PLAIN = 'UPDATE orders SET ship_address_enc = $3 WHERE id = $1 AND ship_address_enc = $2';
    const RESEAL = 'SELECT orders_reseal_address($1, $2, $3) AS done';

    it('CV-20 the same address under another key moves neither counter; the same key, or a lower generation, is another content', async () => {
      const { id } = await order();
      const before = await row(id);
      const reseal = async (from: string, to: string) => ((await tx((q) => q(RESEAL, [id, from, to]))).rows[0] as { done: boolean }).done;
      expect(await reseal('v2.k1.a.b.c', 'v2.k2.d.e.f')).toBe(true);
      expect(await reseal('v2.k1.a.b.c', 'v2.k3.d.e.f'), 'changed since it was read').toBe(false);
      expect(await row(id)).toEqual({ ...before, ship_address_enc: 'v2.k2.d.e.f' });
      expect(await end(reseal('v2.k2.d.e.f', 'v2.k2.x.y.z'))).toBe('23000');
      expect(await end(reseal('v2.k2.d.e.f', 'v1.x.y.z'))).toBe('23000');
      // The door is open for that one statement: not for the next one of the same transaction, and for no other order.
      const other = await order();
      for (const next of [id, other.id]) {
        const twice = tx(async (q) => {
          await q(RESEAL, [id, 'v2.k2.d.e.f', 'v2.k3.d.e.f']);
          await q(PLAIN, next === id ? [id, 'v2.k3.d.e.f', 'v2.k4.d.e.f'] : [next, 'v2.k1.a.b.c', 'v2.k2.a.b.c']);
        });
        expect(await end(twice)).toBe('23000');
      }
      expect(await row(id)).toEqual({ ...before, ship_address_enc: 'v2.k2.d.e.f' });
    });

    it('CV-20 the door is for the order it names, for its sealed address only, and not together with a higher version', async () => {
      const { id } = await order();
      const other = await order();
      const named = (which: string, more: string) =>
        tx(async (q) => {
          await q("SELECT set_config('app.reseal_order', $1, true)", [which]);
          await q(`UPDATE orders SET ship_address_enc = 'v2.k2.d.e.f'${more} WHERE id = $1`, [id]);
        });
      expect(await end(named(other.id, ''))).toBe('23000');
      expect(await end(named(id, ", notes = 'khác'"))).toBe('23000');
      expect(await end(named(id, ", status = 'CANCELLED', cancelled_at = now()"))).toBe('23000');
      expect(await counters(id)).toEqual([1, 1]);
      await named(id, ', version = version + 1');
      expect(await counters(id), 'with a higher version it counts like any other change').toEqual([2, 2]);
    });

    it('CV-20 only orders_reseal_address opens that door: no other function and no code names its setting', async () => {
      const functions = await admin.query<{ f: string }>("SELECT proname AS f FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc LIKE '%reseal_order%' ORDER BY 1");
      expect(functions.rows.map((r) => r.f)).toEqual(['orders_content_version', 'orders_reseal_address']);
      const root = join(__dirname, '../../..');
      const files = ['apps/api/src', 'packages/db/src'].flatMap((dir) =>
        readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
          .filter((f) => f.isFile() && f.name.endsWith('.ts'))
          .map((f) => join(f.parentPath, f.name)),
      );
      expect(files.length).toBeGreaterThan(300);
      expect(files.filter((f) => readFileSync(f, 'utf8').includes('reseal_order'))).toEqual([]);
    });
  });
});
