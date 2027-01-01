import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { SealedColumnRepository, type SealedColumn } from '../application/reencrypt';

/** The re-encryptable columns. Table and column names are fixed here, never taken from input. */
const COLUMNS: (SealedColumn & { table: string; column: string })[] = [
  { name: 'customers.phone_enc', field: 'customer.phone', table: 'customers', column: 'phone_enc' },
  { name: 'customer_addresses.phone_enc', field: 'address.phone', table: 'customer_addresses', column: 'phone_enc' },
  { name: 'customer_addresses.line_enc', field: 'address.line', table: 'customer_addresses', column: 'line_enc' },
  { name: 'orders.ship_address_enc', field: 'order.ship_address', table: 'orders', column: 'ship_address_enc' },
  { name: 'order_change_requests.before_enc', field: 'order_change.content', table: 'order_change_requests', column: 'before_enc' },
  { name: 'order_change_requests.proposed_enc', field: 'order_change.content', table: 'order_change_requests', column: 'proposed_enc' },
  { name: 'shipping_accounts.pickup_enc', field: 'shipping.pickup', table: 'shipping_accounts', column: 'pickup_enc' },
];
const byName = (name: string) => {
  const c = COLUMNS.find((x) => x.name === name);
  if (!c) throw new Error(`unknown sealed column ${name}`);
  return c;
};

@Injectable()
export class PgSealedColumnRepository extends SealedColumnRepository {
  columns(): readonly SealedColumn[] {
    return COLUMNS;
  }

  stale(tx: Tx, column: string, activeKeyId: string, limit: number): Promise<{ id: string; sealed: string }[]> {
    const c = byName(column);
    return queryMany(
      tx,
      z.object({ id: z.string(), sealed: z.string() }),
      `SELECT id, ${c.column} AS sealed FROM ${c.table} WHERE ${c.column} IS NOT NULL AND ${c.column} NOT LIKE $1 ORDER BY id LIMIT $2`,
      [`v2.${activeKeyId}.%`, limit],
    );
  }

  async rewrite(tx: Tx, column: string, read: { id: string; sealed: string }, sealed: string): Promise<boolean> {
    const c = byName(column);
    if (c.table === 'orders') {
      // The same address under another key is no change of the order: the one way that keeps its version (ADR-016 §3.1, 11.D-A3).
      const r = await queryOne(tx, z.object({ done: z.boolean() }), 'SELECT orders_reseal_address($1, $2, $3) AS done', [read.id, read.sealed, sealed]);
      return r?.done === true;
    }
    return (await execute(tx, `UPDATE ${c.table} SET ${c.column} = $3 WHERE id = $1 AND ${c.column} = $2`, [read.id, read.sealed, sealed])) === 1;
  }
}
