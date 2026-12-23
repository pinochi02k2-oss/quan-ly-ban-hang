import type { TransactionRunner } from '../../src/shared/application/transaction';
import type { OutboxHandler } from '../../src/modules/outbox/application/outbox-dispatcher.port';
import { execute } from '../../src/shared/infrastructure/db/sql';

/**
 * WRK-09: `count` handlers wait for each other, then each opens its own transaction. `twoConnections` wraps them in the
 * worker's old outer transaction (the fault): with a pool of `count`, every connection is then held by a waiting job.
 * `release` makes the waiting handlers fail, which rolls the outer transactions back and frees their connections.
 */
export function connectionBarrier(db: TransactionRunner, count: number, twoConnections: boolean): { handler: OutboxHandler; all: Promise<void>; release: () => void } {
  let arrived = 0;
  let open!: () => void;
  let release!: () => void;
  const all = new Promise<void>((res) => (open = res));
  const released = new Promise<never>((_, rej) => (release = () => rej(new Error('released by the test'))));
  released.catch(() => undefined);
  const inner: OutboxHandler = async (event) => {
    if (++arrived === count) open();
    await Promise.race([all, released]);
    await Promise.race([db.inTenant({ tenantId: event.tenantId }, (t) => execute(t, 'SELECT 1')), released]);
  };
  return { handler: twoConnections ? (event) => db.inTenant({ tenantId: event.tenantId }, () => inner(event)) : inner, all, release };
}

export async function within(ms: number, work: Promise<unknown>): Promise<'done' | 'timeout'> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work.then(() => 'done' as const), new Promise<'timeout'>((res) => (timer = setTimeout(() => res('timeout'), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** A real PostgreSQL error whose message and detail hold personal data (WRK-02, WRK-03). */
export const PERSONAL = { phone: '0987123654', email: 'khuyet@example.com', address: '12 Lê Lợi' };
export const raisePersonal = `DO $$ BEGIN RAISE EXCEPTION 'khách ${PERSONAL.phone} ${PERSONAL.email} ${PERSONAL.address}'
  USING DETAIL = 'Key (phone)=(${PERSONAL.phone}) ${PERSONAL.email} ${PERSONAL.address}', ERRCODE = '23505'; END $$`;
