import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, expect, inject, vi } from 'vitest';
import { AuditLog } from '../../src/modules/audit/application/audit-log.port';
import { DecideApproval, OpenApprovalRequest } from '../../src/modules/exports/application/approvals';
import { GenerateExportFiles } from '../../src/modules/exports/application/files';
import { CreateBatchForRun, MarkStaleVersions } from '../../src/modules/exports/application/versions';
import { TokenIssuer } from '../../src/modules/identity/application/ports';
import { GrantMemberRole, RevokeMemberRole } from '../../src/modules/identity/application/use-cases/dedicated-roles';
import { StepUpVerifier } from '../../src/modules/identity/application/use-cases/step-up';
import { ConsolidateLivestream } from '../../src/modules/live/application/consolidation';
import { ProcessWebhookEvent, ResolveReviewItem } from '../../src/modules/live/application/use-cases';
import { FinishCancellation, RecordCancellationOutcome, RequestCancellation } from '../../src/modules/order-changes/application/cancellation-use-cases';
import { DecideOrderChange, RecordChangeOutcome, RequestOrderChange, WithdrawOrderChange, type AskInput } from '../../src/modules/order-changes/application/use-cases';
import type { Outcome } from '../../src/modules/order-changes/domain/change';
import { OrderService } from '../../src/modules/orders/application/order-service';
import { OrderRepository } from '../../src/modules/orders/application/ports';
import { CancelOrder, RefreshOrderSummaries, UpdateOrder, UpdateOrderItem } from '../../src/modules/orders/application/use-cases';
import { orderRef } from '../../src/modules/payments/application/order-financials';
import { ImportBankStatement } from '../../src/modules/payments/application/reconciliation';
import { RecordPayment, RecordRefund, VerifyPayment } from '../../src/modules/payments/application/use-cases';
import { DecidePolicy, ProposePolicy } from '../../src/modules/policies/application/policies';
import type { PolicyKey } from '../../src/modules/policies/domain/policies';
import { ConnectShippingAccount } from '../../src/modules/shipping/application/accounts';
import { StartFileBSubmission } from '../../src/modules/shipping/application/file-b-start';
import { OpenOrderHold } from '../../src/modules/shipping/application/order-hold';
import { ImportCarrierResults } from '../../src/modules/shipping/application/result-import';
import { SubmitApprovedItem } from '../../src/modules/shipping/application/submit-approved-item';
import { CreateShipment, IngestTrackingEvents } from '../../src/modules/shipping/application/tracking';
import { addMember, provisionTenant } from '../../src/modules/tenancy/infrastructure/provisioning';
import { TransactionRunner } from '../../src/shared/application/transaction';
import type { AuthContext } from '../../src/shared/domain/auth-context';
import { Money } from '../../src/shared/domain/money';
import { PERMISSIONS } from '../../src/shared/domain/permissions';
import { Db } from '../../src/shared/infrastructure/db/db';
import { insertCarrierRow, insertResolvedHold } from './carrier-rows';
import { addressOnEveryOrder, pendingScenario, shippingFeeOnEveryOrder } from './flows';
import { bearer, createHarness, login, type Harness } from './harness';
import { onStatements, type Statement } from './statements';
import { createWorld, type World } from './world';

/** A call of a use case that is being watched. A point is a place where it can stand still or break off: right after a new lock, for one. */
interface Watched {
  points: string[];
  locked: Set<string>;
  pid: number;
  /** Its transactions: when BEGIN had come back, and when the last statement before the end had. In between it was open for certain. */
  open: { from: number; to: number }[];
  stop: number;
  breaks: boolean;
  reached: () => void;
  released: Promise<void>;
}
const watched = new AsyncLocalStorage<Watched>();

const refusal = (code: string) => Object.assign(new Error(code), { code });

async function reach(w: Watched, point: string): Promise<void> {
  if (w.points.push(point) - 1 !== w.stop) return;
  w.reached();
  await w.released;
  if (w.breaks) throw refusal('BROKEN_OFF');
}

/**
 * Notes the rows that a statement has locked or inserted, and gives their table when the transaction had not locked one of them before.
 * A row is known by its id; a statement that does not say which rows it was about counts as new. The locks for foreign keys are left out:
 * they come with an INSERT, and the next point follows it.
 */
function newLock({ text, params, rows, count }: Statement, locked: Set<string>): string | undefined {
  const inserts = /^INSERT INTO (\w+)/.exec(text)?.[1];
  const table = inserts ?? /^UPDATE (\w+)/.exec(text)?.[1] ?? (/ FOR (NO KEY |KEY )?(UPDATE|SHARE)\b/.test(text) ? /\bFROM (\w+)/.exec(text)?.[1] : undefined);
  if (!table || count === 0) return undefined;
  const condition = text.slice(text.indexOf(' WHERE ')); // the first one: what follows may be about other rows
  const ids = rows[0]?.id ? rows.map((r) => r.id) : /^ WHERE id = (ANY\()?\$1\b/.test(condition) ? [params[0]].flat() : [JSON.stringify([text, params])];
  const news = ids.map((id) => `${table} ${String(id)}`).filter((row) => !locked.has(row));
  for (const row of news) locked.add(row);
  return news.length > 0 && (!inserts || text.includes(' DO UPDATE ')) ? table : undefined;
}

type Call = () => Promise<unknown>;
export type Flow = (x: Shop) => Promise<Call>;

export interface Shop {
  tenantId: string;
  owner: AuthContext;
  staff: AuthContext;
  live: string;
  /** Order ids by buyer: `paid` has paid in full, the two others a deposit. All three can be approved. */
  orders: { paid: string; deposit: string; third: string };
}

/** What a call ended with: 'ok', the code of a refusal with its reason, or the SQLSTATE of a database error. */
const outcome = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => 'ok',
    (e: { code?: string; message: string; details?: { reason?: string } }) => [e.code ?? `? ${e.message}`, e.details?.reason].filter(Boolean).join(' '),
  );

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What two flows of a shop share: the first one that needs it makes it. */
const once = <T>(make: (x: Shop) => Promise<T>) => {
  const made = new WeakMap<Shop, Promise<T>>();
  return (x: Shop): Promise<T> => {
    const it = made.get(x) ?? make(x);
    made.set(x, it);
    return it;
  };
};

/** Every order in which the entries of `list` can come, and in how many pairs it differs from the given one. */
const orders = (list: readonly number[]): { order: number[]; swapped: number }[] =>
  list.length === 0
    ? [{ order: [], swapped: 0 }]
    : list.flatMap((first, i) => orders(list.filter((n) => n !== first)).map((rest) => ({ order: [first, ...rest.order], swapped: i + rest.swapped })));

/** For use inside `describe`: the application, new shops for it, and calls that stand still where a test wants them to. `lanes` shops are in use at a time. */
export function bench(label: string, lanes = 6) {
  let h!: Harness;
  let db!: pg.Pool;
  let world!: World;
  let ignore!: () => void;
  beforeAll(async () => {
    db = new pg.Pool({ connectionString: inject('adminUrl'), max: lanes });
    world = await createWorld(db, label);
    h = await createHarness();
    h.app.get(Db).pool.options.max = 5 * lanes; // a call that waits for a connection would look like one that waits for nobody
    await login(h, world.a.owner, world.a.slug); // enrols the second factor, which belongs to the person and not to the shop
    const audit = h.app.get(AuditLog);
    const record = audit.record.bind(audit);
    vi.spyOn(audit, 'record').mockImplementation(async (tx, entry) => {
      await record(tx, entry);
      const w = watched.getStore();
      if (!w || w.locked.has('entry')) return;
      w.locked.add('entry');
      await reach(w, 'the first audit entry');
    });
    ignore = onStatements(async (s) => {
      const w = watched.getStore();
      if (!w) return;
      w.pid = s.client.processID;
      if (s.text === 'BEGIN') {
        w.locked.clear();
        w.open.push({ from: performance.now(), to: 0 });
      } else if (s.text !== 'COMMIT' && s.text !== 'ROLLBACK') w.open.at(-1)!.to = performance.now();
      if (s.text.startsWith('INSERT INTO audit_logs')) return reach(w, 'the commit');
      const table = newLock(s, w.locked);
      if (table) await reach(w, table);
    });
  });
  afterAll(async () => {
    ignore?.();
    await h?.close();
    await db?.end();
  });

  /** A new shop of the same people: a livestream with three orders, and its first version, which waits for a decision. */
  const shop = async (): Promise<Shop> => {
    const slug = `${label}-${randomUUID().slice(0, 12)}`;
    const { owner: o, staff: s } = world.a;
    const tenantId = await provisionTenant(db, { slug, name: slug, ownerUserId: o.id });
    const membership = (await db.query<{ id: string }>('SELECT id FROM tenant_members WHERE tenant_id = $1', [tenantId])).rows[0]!.id;
    const person = (userId: string, membershipId: string): AuthContext => ({ userId, tenantId, membershipId, scope: 'full', permissions: new Set(PERMISSIONS), totpEnabled: true, actor: { kind: 'user' } });
    const [owner, staff] = [person(o.id, membership), person(s.id, await addMember(db, { tenantId, userId: s.id, roleCodes: ['order_staff'] }))];
    const [ownerToken, staffToken] = [owner, staff].map((a) => h.app.get(TokenIssuer).issueAccess({ userId: a.userId, tenantId, membershipId: a.membershipId, scope: 'full' })) as [string, string];
    const account = await h.http().post('/social-accounts').set(bearer(ownerToken)).send({ platform: 'MANUAL', externalId: slug, displayName: 'Bán tay' });
    const x = await pendingScenario(h, db, {
      tenantId,
      owner: ownerToken,
      staff: staffToken,
      socialAccountId: (account.body as { id: string }).id,
      beforeEnd: async (live) => {
        await addressOnEveryOrder(h, db, ownerToken)(live);
        await shippingFeeOnEveryOrder(h, db, ownerToken)(live);
        const third = (await db.query<{ id: string }>("SELECT id FROM orders WHERE livestream_id = $1 AND NOT EXISTS (SELECT 1 FROM payment_transactions p WHERE p.order_id = orders.id)", [live])).rows[0]!.id;
        await pay({ owner, staff }, third, '200000');
      },
    });
    return { tenantId, owner, staff, live: x.live, orders: { paid: x.orders.paid, deposit: x.orders.deposit, third: x.orders.unpaid } };
  };
  const recordPayment = (by: Pick<Shop, 'staff'>, orderId: string, amount: string) =>
    h.app.get(RecordPayment).execute(by.staff, orderId, { amount: Money.parse(amount), method: 'BANK_TRANSFER', purpose: 'DEPOSIT', provider: 'MANUAL', providerRef: null, occurredAt: new Date(), evidenceRef: null, note: null });
  const verify = (by: Pick<Shop, 'owner'>, id: string) => h.app.get(VerifyPayment).execute(by.owner, id, { evidenceRef: 'sk#1', note: null });
  const pay = async (by: Pick<Shop, 'owner' | 'staff'>, orderId: string, amount: string) => verify(by, (await recordPayment(by, orderId, amount)).transaction.id);

  /** Starts a call. With `stop` it stands still at that point (0 is the first) until `release`, and with `breaks` it then fails there. */
  const start = (call: Call, stop = -1, breaks = false) => {
    let release!: () => void;
    let reached!: () => void;
    const released = new Promise<void>((r) => (release = r));
    const at = new Promise<void>((r) => (reached = r));
    const w: Watched = { points: [], locked: new Set(), pid: 0, open: [], stop, breaks, reached, released };
    const ended = watched.run(w, () => outcome(call()));
    return { w, ended, release, stands: Promise.race([at.then(() => true), ended.then(() => false)]) };
  };

  const actor = (x: Shop) => ({ tenantId: x.tenantId, userId: null });
  const one = async <T extends pg.QueryResultRow>(sql: string, params: unknown[]) => (await db.query<T>(sql, params)).rows[0]!;
  const versionOf = async (orderId: string) => (await one<{ version: number }>('SELECT version FROM orders WHERE id = $1', [orderId])).version;
  const lineOf = (orderId: string) => one<{ id: string; variant: string }>('SELECT id, variant_id AS variant FROM order_items WHERE order_id = $1', [orderId]);
  const propose = async (x: Shop, key: PolicyKey, value: object) => (await h.app.get(ProposePolicy).execute(x.owner, key, value, 'Theo quyết định của chủ shop')).id;

  /** The version that waits for a decision about the livestream as it is now: of a second batch when the first one has been decided. */
  const waiting = async (x: Shop): Promise<{ id: string; hash: string }> => {
    const current = () =>
      one<{ id: string; status: string; hash: string }>(
        'SELECT v.id, v.status, v.content_hash AS hash FROM order_export_batches b JOIN order_export_versions v ON v.id = b.current_version_id WHERE b.livestream_id = $1 ORDER BY b.created_at DESC LIMIT 1',
        [x.live],
      );
    await h.app.get(MarkStaleVersions).execute(actor(x), { all: true }, 'test');
    if (!['GENERATED', 'PENDING_APPROVAL'].includes((await current()).status)) {
      const run = await h.app.get(ConsolidateLivestream).execute(actor(x), x.live, 'MANUAL');
      await h.app.get(CreateBatchForRun).execute(actor(x), { runId: run.id, livestreamId: x.live });
    }
    const v = await current();
    await h.app.get(GenerateExportFiles).execute(actor(x), v.id);
    await h.app.get(OpenApprovalRequest).execute(actor(x), v.id);
    return v;
  };
  const approveAll = (x: Shop, v: { id: string; hash: string }) =>
    h.app.get(DecideApproval).execute(x.owner, v.id, { decision: 'APPROVE_ALL', contentHashSeen: v.hash }, { ip: null, userAgent: null, idempotencyKey: randomUUID() });

  const sending = async (x: Shop) => {
    const v = await waiting(x);
    const { items } = await approveAll(x, v);
    const pickup = { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' };
    const account = await h.app.get(ConnectShippingAccount).execute(x.owner, { carrierCode: 'GHN', displayName: 'GHN mô phỏng', simulated: true, pickup, defaultService: 'STANDARD' });
    const approvalItemId = items.find((i) => i.orderId === x.orders.deposit)!.id;
    const call = async () => {
      const r = await h.app.get(SubmitApprovedItem).execute(actor(x), { approvalItemId, shippingAccountId: account.id });
      if (r.outcome !== 'SUCCEEDED') throw refusal('reason' in r ? r.reason : r.outcome);
    };
    return { versionId: v.id, approvalItemId, accountId: account.id, call };
  };

  /** The order `deposit` with two pieces is at the carrier. */
  const atCarrier = once(async (x) => {
    await (await flows.line(x))();
    await (await sending(x)).call();
  });
  /** Its first sending has failed for certain, and a hold was put on it and taken back. */
  const failed = once(async (x) => {
    await (await flows.line(x))();
    const s = await sending(x);
    await insertResolvedHold(db, { tenantId: x.tenantId, orderId: x.orders.deposit, userId: x.owner.userId });
    await insertCarrierRow(db, { versionId: s.versionId, approvalItemId: s.approvalItemId, staffId: x.staff.userId, accountId: s.accountId }, 'FAILED_RETRYABLE');
    return s;
  });
  type There = (x: Shop) => Promise<unknown>;
  const ROLE = 'order_change_approver';
  /** A manager to whom the owner gave the role that decides about changes of such an order. */
  const approver = once(async (x): Promise<AuthContext> => {
    const { id } = world.a.admin;
    const who = { ...x.owner, userId: id, membershipId: await addMember(db, { tenantId: x.tenantId, userId: id, roleCodes: ['shop_manager'] }) };
    await h.app.get(GrantMemberRole).execute(x.owner, who.membershipId, ROLE, 'phụ trách duyệt thay đổi');
    return who;
  });
  const ask = async (x: Shop, wish: Partial<AskInput>) => {
    const p = { orderVersion: await versionOf(x.orders.deposit), reason: 'khách nhắn xin đổi', lines: [], undo: [], noPickupOnPortal: false, ...wish };
    return () => h.app.get(RequestOrderChange).execute(x.staff, x.orders.deposit, p);
  };
  const less = async (x: Shop) => ({ notes: 'giao buổi tối', orderDiscount: Money.parse('3000'), lines: [{ itemId: (await lineOf(x.orders.deposit)).id, quantity: 1, lineDiscount: Money.parse('2000') }] });
  /** A request for one piece less, two discounts and other notes. */
  const requested = once(async (x) => (await (await ask(x, await less(x)))()).id);
  const approve = async (x: Shop, id: string) => {
    const who = await approver(x);
    return () => h.app.get(DecideOrderChange).execute(who, id, { decision: 'APPROVE', note: null });
  };
  const outcomeOfNotes = (x: Shop, id: string, o: Outcome) => h.app.get(RecordChangeOutcome).execute(x.staff, id, { part: 'NOTES', outcome: o, reason: o === 'FAILED' ? 'REFUSED' : null, codOnPortal: null, note: null });
  /** The carrier did not change the notes, so staff ask to put them back. */
  const undoing = once(async (x) => {
    const change = await requested(x);
    await (await approve(x, change))();
    await outcomeOfNotes(x, change, 'FAILED');
    return { change, undo: (await (await ask(x, { undo: ['NOTES'] }))()).id };
  });

  const makeShipment = async (x: Shop) => {
    const { id } = await one<{ id: string }>("SELECT id FROM carrier_batch_results WHERE order_id = $1 AND status = 'SUCCEEDED'", [x.orders.deposit]);
    return () => h.app.get(CreateShipment).execute(actor(x), id);
  };
  /** The order `deposit` is at the carrier, and LSC follows its parcel. */
  const shipped = once(async (x) => {
    await atCarrier(x);
    return (await (await makeShipment(x))())!.id;
  });
  /** As if the buyer of `deposit` had not paid: only such an order can be cancelled directly. The database keeps every payment, so its rules are left out. */
  const unpaid = once(async (x) => {
    const c = await db.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL session_replication_role = replica');
      await c.query('DELETE FROM payment_transactions WHERE order_id = $1', [x.orders.deposit]);
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    await h.app.get(RefreshOrderSummaries).execute(x.tenantId);
  });
  const shippedUnpaid = once(async (x) => {
    await unpaid(x);
    return shipped(x);
  });
  /** The carrier reports these states of a parcel, a minute apart, the first one an hour ago. */
  const report = (x: Shop, shipmentId: string, ...states: string[]) =>
    h.app.get(IngestTrackingEvents).execute(
      actor(x),
      shipmentId,
      'POLL',
      states.map((s, i) => ({ carrierEventId: `${s}-${shipmentId}`, rawStatus: `sim.${s}`, occurredAt: new Date(Date.now() - 3_600_000 + i * 60_000) })),
    );
  /** The carrier has cancelled the parcel. */
  const endedThere = once(async (x) => report(x, await shippedUnpaid(x), 'cancelled'));

  const askCancel = async (x: Shop) => {
    const orderVersion = await versionOf(x.orders.deposit);
    return () => h.app.get(RequestCancellation).execute(x.staff, x.orders.deposit, { orderVersion, reason: 'khách không mua nữa' });
  };
  const cancelAsked = once(async (x) => (await (await askCancel(x))()).id);
  /** Its cancellation is approved. */
  const cancelling = once(async (x) => {
    const id = await cancelAsked(x);
    await (await approve(x, id))();
    return id;
  });
  const cancelledOnPortal = (x: Shop, id: string) =>
    h.app.get(RecordCancellationOutcome).execute(x.staff, id, { said: { outcome: 'SUCCEEDED', parcelEnd: 'CANCELLED' }, note: null, evidence: { contentType: 'application/pdf', base64: Buffer.from('%PDF-1.4').toString('base64') } });
  const recordRefund = async (x: Shop) => {
    const paid = await one<{ id: string; amount: string }>("SELECT id, amount::text FROM payment_transactions WHERE order_id = $1 AND type = 'PAYMENT' AND status = 'VERIFIED'", [x.orders.deposit]);
    return h.app.get(RecordRefund).execute(x.staff, paid.id, { type: 'REFUND', amount: Money.parse(paid.amount), method: 'BANK_TRANSFER', provider: 'MANUAL', providerRef: null, occurredAt: new Date(), reason: 'trả lại tiền cho khách', evidenceRef: null });
  };
  const onPortal = once(async (x) => cancelledOnPortal(x, await cancelling(x)));
  /** Its parcel has been cancelled on the portal, for a cancellation that is approved. */
  const cancelledThere: There = async (x) => {
    await shipped(x);
    await onPortal(x);
  };
  /** The deposit has gone back, which is possible only when nothing of the order can reach the buyer any more. */
  const refunded = once(async (x) => verify(x, (await recordRefund(x)).transaction.id));
  const finish = async (x: Shop) => {
    await refunded(x);
    return async () => {
      if (!(await h.app.get(FinishCancellation).after(x.tenantId, x.orders.deposit))) throw refusal('NOT_ENDED');
    };
  };

  /** A comment of the buyer of `deposit` that waits for a person: it came after the end of the livestream. */
  const wish = async (x: Shop) =>
    (
      await one<{ id: string }>(
        `WITH c AS (INSERT INTO live_comments (tenant_id, livestream_id, platform, platform_comment_id, author_platform_id, author_name, raw_text, ordering_source, received_at, parse_status)
           SELECT c.tenant_id, c.livestream_id, c.platform, gen_random_uuid()::text, c.author_platform_id, 'khách', 'A12 nữa', 'ARRIVAL', now(), 'NEEDS_REVIEW'
             FROM live_comments c JOIN order_items i ON i.id = c.order_item_id WHERE i.order_id = $1 LIMIT 1 RETURNING tenant_id, id)
         INSERT INTO review_queue_items (tenant_id, kind, comment_id, reasons) SELECT tenant_id, 'COMMENT_PARSE', id, '{LIVESTREAM_NOT_LIVE}' FROM c RETURNING id`,
        [x.orders.deposit],
      )
    ).id;
  const sameWish = once(wish);
  const later = async (x: Shop, reviewItemId: string) => {
    const { variant } = await lineOf(x.orders.deposit);
    return () => h.app.get(ResolveReviewItem).execute(x.staff, reviewItemId, { action: 'CREATE_ITEM', variantId: variant, quantity: 1, newOrder: true, note: 'khách nhắn thêm một cái' });
  };

  /** The flows. Each makes what its call needs, and gives the call. */
  const flows = {
    decide: async (x: Shop): Promise<Call> => {
      const v = await waiting(x);
      return () => approveAll(x, v);
    },
    edit: async (x: Shop): Promise<Call> => {
      const v = await versionOf(x.orders.deposit);
      return () => h.app.get(UpdateOrder).execute(x.owner, x.orders.deposit, v, { notes: 'giao buổi chiều' });
    },
    line: async (x: Shop): Promise<Call> => {
      const [v, { id }] = [await versionOf(x.orders.deposit), await lineOf(x.orders.deposit)];
      return () => h.app.get(UpdateOrderItem).execute(x.owner, id, v, { quantity: 2 });
    },
    /** A program that forgets to lock the order before it writes a line of it. */
    careless: async (x: Shop): Promise<Call> => {
      const { id } = await lineOf(x.orders.deposit);
      return () =>
        h.app.get(TransactionRunner).inTenant(x.owner, async (t) => {
          await h.app.get(OrderRepository).updateItem(t, id, { lineDiscount: Money.parse('1000') });
          await h.app.get(OrderService).bumpVersion(t, (await h.app.get(OrderRepository).getOrder(t, x.orders.deposit))!);
        });
    },
    record: async (x: Shop): Promise<Call> => () => recordPayment(x, x.orders.deposit, '70000'),
    verify: async (x: Shop, orderId = x.orders.deposit): Promise<Call> => {
      const { transaction } = await recordPayment(x, orderId, '70000');
      return () => verify(x, transaction.id);
    },
    /** The buyer who came first waits for the stock that the last one has: the consolidation gives it back. `left` pieces are still there. */
    consolidate: async (x: Shop, left = 0): Promise<Call> => {
      const { id, variant } = await lineOf(x.orders.paid);
      await db.query(
        `UPDATE stock_reservations SET status = 'RELEASED', released_at = now() WHERE order_item_id = '${id}';
         UPDATE order_items SET status = 'WAITLISTED' WHERE id = '${id}';
         UPDATE orders SET version = version + 1 WHERE id = '${x.orders.paid}';
         UPDATE product_variants SET sellable_qty = ${left} WHERE id = '${variant}'`,
      );
      return () => h.app.get(ConsolidateLivestream).execute({ tenantId: x.tenantId, userId: x.owner.userId }, x.live, 'MANUAL');
    },
    /** The same with one piece left: whoever comes first takes it. */
    lastPiece: (x: Shop): Promise<Call> => flows.consolidate(x, 1),
    /** The check that follows a change, which was made after the version. */
    recheck: async (x: Shop): Promise<Call> => {
      await (await flows.edit(x))();
      return () => h.app.get(MarkStaleVersions).execute(actor(x), { orderId: x.orders.deposit }, 'order changed');
    },
    /** A bank statement whose three lines are matched and verified at once. */
    statement: async (x: Shop): Promise<Call> => {
      await h.app.get(DecidePolicy).execute(x.owner, await propose(x, 'reconciliation', { autoMatchExactReference: true, autoVerifyExactMatch: true }), 'APPROVE');
      const lines = Object.values(x.orders).sort().reverse().map((id) => `${new Date().toISOString()},1000,CK LSC ${orderRef(id)},FT${randomUUID().slice(0, 8)}`);
      return () => h.app.get(ImportBankStatement).execute(x.staff, { format: 'GENERIC_CSV', filename: 'sao-ke.csv', content: ['date,amount,description,reference', ...lines].join('\n') });
    },
    /** Comments from the time of the livestream, one of each buyer: two wait, and with the third one, just edited, all are read. */
    comments: async (x: Shop): Promise<Call> => {
      const live = `pl-${randomUUID()}`;
      await db.query('UPDATE livestreams SET platform_live_id = $2 WHERE id = $1', [x.live, live]);
      for (const [i, id] of Object.values(x.orders).sort().entries()) {
        await db.query(
          `WITH buyer AS (INSERT INTO customer_identities (tenant_id, customer_id, platform, platform_user_id, display_name) SELECT tenant_id, customer_id, 'FACEBOOK_PAGE', 'fb-' || id, 'khách' FROM orders WHERE id = $1)
           INSERT INTO live_comments (tenant_id, livestream_id, platform, platform_comment_id, author_platform_id, author_name, raw_text, platform_created_at, ordering_source, received_at, parse_status)
             SELECT l.tenant_id, l.id, 'FACEBOOK_PAGE', 'c-' || $1, 'fb-' || $1, 'khách', 'A12', l.ended_at - $3 * interval '1 second', 'PLATFORM', l.ended_at, 'PENDING' FROM livestreams l WHERE l.id = $2`,
          [id, x.live, i + 1],
        );
      }
      const payload = { data: { liveId: live, commentId: `c-${x.orders.third}`, authorId: `fb-${x.orders.third}`, authorName: 'khách', text: 'A12 x2', createdAt: new Date().toISOString() } };
      const { id } = await one<{ id: string }>(
        `INSERT INTO webhook_events (tenant_id, provider, provider_event_id, social_account_id, event_type, sent_at, payload_hash, payload, is_simulated)
           SELECT l.tenant_id, 'facebook', gen_random_uuid()::text, a.id, 'live_comment', now(), repeat('0', 64), $2::jsonb, a.is_simulated FROM livestreams l JOIN social_accounts a ON a.id = l.social_account_id WHERE l.id = $1 RETURNING id`,
        [x.live, JSON.stringify(payload)],
      );
      return () => h.app.get(ProcessWebhookEvent).execute(x.tenantId, id);
    },
    /** One order of a batch that has been approved goes to the carrier. */
    submit: async (x: Shop): Promise<Call> => (await sending(x)).call,
    /** The same, when the first try has failed, and a hold was put on the order and taken back. */
    resubmit: async (x: Shop): Promise<Call> => (await failed(x)).call,
    /** Staff ask for a change of an order that the carrier has. */
    ask: async (x: Shop, there: There = atCarrier): Promise<Call> => {
      await there(x);
      return ask(x, await less(x));
    },
    askAfterFailure: (x: Shop): Promise<Call> => flows.ask(x, failed),
    /** A second person approves it: one piece goes back to the stock, and the COD falls. */
    approveChange: async (x: Shop, there: There = atCarrier): Promise<Call> => {
      await there(x);
      return approve(x, await requested(x));
    },
    approveAfterFailure: (x: Shop): Promise<Call> => flows.approveChange(x, failed),
    takeBack: async (x: Shop): Promise<Call> => {
      await atCarrier(x);
      const id = await requested(x);
      return () => h.app.get(WithdrawOrderChange).execute(x.staff, id, 'khách thôi không đổi nữa');
    },
    /** The same second person approves that a part goes back, which the carrier did not change. */
    approveUndo: async (x: Shop): Promise<Call> => {
      await atCarrier(x);
      return approve(x, (await undoing(x)).undo);
    },
    /** Staff find out that the carrier did change it. */
    correctOutcome: async (x: Shop): Promise<Call> => {
      await atCarrier(x);
      const { change } = await undoing(x);
      return () => outcomeOfNotes(x, change, 'SUCCEEDED');
    },
    /** The owner takes the role away from the person who decides. */
    takeRole: async (x: Shop): Promise<Call> => {
      const { membershipId } = await approver(x);
      return () => h.app.get(RevokeMemberRole).execute(x.owner, membershipId, ROLE, 'không còn phụ trách');
    },
    /** "Retry failed" on a version that is not the current one any more: it closes the failed rows, so that their orders are free. */
    closeFailed: async (x: Shop): Promise<Call> => {
      const { versionId } = await failed(x);
      return () => h.app.get(SubmitApprovedItem).closeFailedOf(actor(x), versionId, 'VERSION_NOT_CURRENT');
    },
    /** Another order of the batch was changed after its version, so the batch gets a new one. */
    regenerate: async (x: Shop): Promise<Call> => {
      await failed(x);
      await h.app.get(UpdateOrder).execute(x.owner, x.orders.third, await versionOf(x.orders.third), { notes: 'giao buổi sáng' });
      return () => h.app.get(MarkStaleVersions).execute(actor(x), { all: true }, 'test');
    },
    /** From now on the buyers pay the shipping fee at the door: another COD for two of the orders. */
    policy: async (x: Shop, collectFromRecipient = true): Promise<Call> => {
      const id = await propose(x, 'shipping_fee', { collectFromRecipient, appliesTo: 'UNPAID_AND_PARTIAL' });
      return () => h.app.get(DecidePolicy).execute(x.owner, id, 'APPROVE');
    },
    /** The same back again: this proposal takes the place of an approved version. */
    policyBack: async (x: Shop): Promise<Call> => {
      await (await flows.policy(x))();
      return flows.policy(x, false);
    },
    /** LSC makes the shipment of a parcel, a moment after the answer of the carrier. */
    makeShipment: async (x: Shop): Promise<Call> => {
      await atCarrier(x);
      return makeShipment(x);
    },
    /** Staff ask to cancel an order that the carrier has. */
    cancel: async (x: Shop, there: There = shipped): Promise<Call> => {
      await there(x);
      return askCancel(x);
    },
    cancelEarly: (x: Shop): Promise<Call> => flows.cancel(x, atCarrier),
    /** A second person approves it. */
    approveCancel: async (x: Shop, there: There = shipped): Promise<Call> => {
      await there(x);
      return approve(x, await cancelAsked(x));
    },
    approveCancelAfterFailure: (x: Shop): Promise<Call> => flows.approveCancel(x, failed),
    /** Staff have cancelled the parcel on the portal. */
    cancelledOnPortal: async (x: Shop): Promise<Call> => {
      await shipped(x);
      const id = await cancelling(x);
      return () => cancelledOnPortal(x, id);
    },
    /** The carrier reports two states at once, the second one after the pickup. */
    pickup: async (x: Shop): Promise<Call> => {
      const shipmentId = await shipped(x);
      return () => report(x, shipmentId, 'pickup_pending', 'picked_up');
    },
    /** Staff write down that the deposit goes back to the buyer. */
    refund: async (x: Shop, there: There = shipped): Promise<Call> => {
      await there(x);
      return () => recordRefund(x);
    },
    refundAfterPortal: (x: Shop): Promise<Call> => flows.refund(x, cancelledThere),
    /** Somebody else confirms it. */
    verifyRefund: async (x: Shop, there: There = shipped): Promise<Call> => {
      await there(x);
      const { transaction } = await recordRefund(x);
      return () => verify(x, transaction.id);
    },
    verifyRefundAfterFailure: (x: Shop): Promise<Call> => flows.verifyRefund(x, failed),
    verifyRefundAfterPortal: (x: Shop): Promise<Call> => flows.verifyRefund(x, cancelledThere),
    /** The deposit is gone, so the event of the refund ends the cancellation with its order: after the parcel was cancelled ... */
    finish: async (x: Shop): Promise<Call> => {
      await shipped(x);
      await onPortal(x);
      return finish(x);
    },
    /** ... or after a sending that had failed, whose row it closes. */
    finishAfterFailure: async (x: Shop): Promise<Call> => {
      await failed(x);
      await cancelling(x);
      return finish(x);
    },
    /** Somebody reports a late waybill of the order, which puts a hold on it. */
    hold: async (x: Shop, orderId = x.orders.deposit): Promise<Call> => () =>
      h.app.get(OpenOrderHold).execute(x.staff, { orderId, source: 'PERSON_REPORT', reason: 'hãng báo có vận đơn muộn', evidence: {}, reported: { carrierCode: 'GHN', waybill: 'GHN-MUON-1' } }),
    /** The same for the order that gives its stock back in `consolidate`. */
    holdGiver: (x: Shop): Promise<Call> => flows.hold(x, x.orders.third),
    /** Staff cancel an order themselves, without a request. */
    cancelNow: async (x: Shop, there: There = unpaid): Promise<Call> => {
      await there(x);
      const v = await versionOf(x.orders.deposit);
      return () => h.app.get(CancelOrder).execute(x.owner, x.orders.deposit, v, 'khách đổi ý');
    },
    submitUnpaid: async (x: Shop): Promise<Call> => {
      await unpaid(x);
      return flows.submit(x);
    },
    /** The same for an order that the carrier has, and for one whose parcel the carrier has cancelled. */
    cancelSent: (x: Shop): Promise<Call> => flows.cancelNow(x, shippedUnpaid),
    cancelEnded: (x: Shop): Promise<Call> => flows.cancelNow(x, endedThere),
    askEnded: (x: Shop): Promise<Call> => flows.cancel(x, endedThere),
    carrierCancels: async (x: Shop): Promise<Call> => {
      const shipmentId = await shippedUnpaid(x);
      return () => report(x, shipmentId, 'cancelled');
    },
    /** Staff sent an approved order by hand, and bring in the file with the waybills of the carrier. */
    importResults: async (x: Shop): Promise<Call> => {
      const { versionId } = await sending(x);
      const csv = `Ma don hang,Ma van don\n${orderRef(x.orders.deposit)},VTP${randomUUID().slice(0, 8)}`;
      return () => h.app.get(ImportCarrierResults).execute(x.owner, versionId, { carrierCode: 'VTP', filename: 'ket-qua.csv', csv });
    },
    /** The buyer wants one piece more, after the livestream. A person opens a new order for it, as the one that they have takes nothing any more. */
    later: async (x: Shop, there: There = shipped): Promise<Call> => {
      await there(x);
      return later(x, await wish(x));
    },
    /** The same item, by two people. */
    laterSame: async (x: Shop): Promise<Call> => {
      await shipped(x);
      return later(x, await sameWish(x));
    },
    laterAfterFailure: (x: Shop): Promise<Call> => flows.later(x, failed),
    laterOnHold: (x: Shop): Promise<Call> => flows.later(x, async () => (await flows.hold(x))()),
    /** Their order still takes goods when this person looks at the comment. */
    laterTooEarly: (x: Shop): Promise<Call> => flows.later(x, async () => undefined),
    /** Somebody with the role for it starts a File B. The R-13 switch has to be on. The code from their phone is not asked for here. */
    startFileB: async (x: Shop): Promise<Call> => {
      const { versionId, accountId } = await sending(x);
      await h.app.get(GrantMemberRole).execute(x.owner, x.staff.membershipId, 'carrier_file_submitter', 'nộp File B');
      const tx = h.app.get(TransactionRunner);
      vi.spyOn(h.app.get(StepUpVerifier), 'run').mockImplementation((auth, _asked, work) => tx.inTenant(auth, (t) => work(t, { method: 'totp', step: 1 })));
      return () => h.app.get(StartFileBSubmission).execute(x.staff, versionId, { challengeId: randomUUID(), code: '', shippingAccountId: accountId });
    },
  };

  /** What the calls ended with (the reason of a refusal depends on when the call looked) and all that they can leave behind, without ids and times. */
  const endOf = async (x: Shop, results: string[]): Promise<Record<string, unknown>> => {
    const tables = {
      orders: 'SELECT id, status, version, content_version, notes, shipping_fee, order_discount FROM orders WHERE tenant_id = $1',
      lines: 'SELECT order_id, quantity, status, line_discount FROM order_items WHERE tenant_id = $1',
      stock: 'SELECT sellable_qty FROM product_variants WHERE tenant_id = $1',
      reservations: 'SELECT quantity, status FROM stock_reservations WHERE tenant_id = $1',
      sums: 'SELECT order_id, final_cod, net_verified_paid, payment_status FROM order_payment_summaries WHERE tenant_id = $1',
      payments: 'SELECT order_id, amount, status FROM payment_transactions WHERE tenant_id = $1',
      comments: 'SELECT raw_text, parse_status FROM live_comments WHERE tenant_id = $1',
      reviews: 'SELECT reasons, status FROM review_queue_items WHERE tenant_id = $1',
      versions: 'SELECT v.version_no, v.status, v.id = b.current_version_id FROM order_export_versions v JOIN order_export_batches b ON b.id = v.batch_id WHERE v.tenant_id = $1',
      requests: 'SELECT status FROM order_approval_requests WHERE tenant_id = $1',
      decisions: 'SELECT d.version_no, d.resulting_status, i.cause FROM approval_decisions d LEFT JOIN approval_invalidations i ON i.decision_id = d.id WHERE d.tenant_id = $1',
      items: 'SELECT order_id, outcome FROM approval_items WHERE tenant_id = $1',
      policies: 'SELECT key, version, status FROM automation_policies WHERE tenant_id = $1',
      sent: 'SELECT order_id, status, cod_sent FROM carrier_batch_results WHERE tenant_id = $1',
      changes: "SELECT kind, status, parts, undo_parts, order_version, parcel_state = 'SENDING_FAILED' AS after_failure, applied_content_version, cod_after, carrier_portal_outcome, decided_by IS NOT NULL AS decided FROM order_change_requests WHERE tenant_id = $1",
      outcomes: `SELECT q.order_version, e.seq, e.part, e.outcome, e.reason_code, e.parcel_end, e.recorded_by IS NOT NULL AS by_person, e.evidence_storage_key IS NOT NULL AS with_file, s.normalized_status, e.carrier_result_id = q.carrier_result_id AS same_parcel
                   FROM order_change_request_events e JOIN order_change_requests q ON q.id = e.request_id LEFT JOIN shipment_events s ON s.id = e.shipment_event_id WHERE e.tenant_id = $1`,
      parcels: 'SELECT order_id, status, end_unconfirmed_since IS NOT NULL AS unconfirmed, last_event_at IS NOT NULL AS reported FROM shipments WHERE tenant_id = $1',
      reports: 'SELECT source, normalized_status, outcome FROM shipment_events WHERE tenant_id = $1',
      alarms: "SELECT kind, detail - 'occurredAt' AS detail FROM shipment_exceptions WHERE tenant_id = $1",
      holds: 'SELECT order_id, state, case_no FROM order_holds WHERE tenant_id = $1',
      later: 'SELECT order_id, original_order_id, original_content_version, original_was, no FROM later_orders WHERE tenant_id = $1',
      events: 'SELECT topic, count(*) FROM outbox_events WHERE tenant_id = $1 GROUP BY topic',
      audit: 'SELECT action, count(*) FROM audit_logs WHERE tenant_id = $1 GROUP BY action',
      chain: 'SELECT ok, reason FROM audit_verify_chain($1)',
    };
    const columns = Object.entries(tables).map(([name, sql]) => `(SELECT json_agg(t::text) FROM (${sql}) t) AS ${name}`);
    const rows = await one<Record<string, string[] | null>>(`SELECT ${columns.join(', ')}`, [x.tenantId]);
    const later = (await db.query<{ id: string; of: string; no: number }>('SELECT order_id AS id, original_order_id AS of, no FROM later_orders WHERE tenant_id = $1', [x.tenantId])).rows;
    const names = new Map(Object.entries(x.orders).map(([name, id]) => [id, name]));
    for (const o of later) names.set(o.id, `${names.get(o.of)} ${o.no}`);
    const named = (row: string) => [...names].reduce((text, [id, name]) => text.replaceAll(id, name), row);
    return { results: results.map((r) => r.split(' ')[0]), ...Object.fromEntries(Object.entries(rows).map(([name, r]) => [name, (r ?? []).map(named).sort()])) };
  };

  /** Runs until `other` waits for a lock of backend `pid` (true) or has ended (false). */
  const waitsFor = async (pid: number, other: Promise<unknown>): Promise<boolean> => {
    let ended = false;
    void other.then(() => (ended = true));
    for (const deadline = Date.now() + 20_000; Date.now() < deadline; await sleep(3)) {
      if (ended) return false;
      if ((await db.query('SELECT 1 FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid)) LIMIT 1', [pid])).rowCount) return true;
    }
    throw new Error('the second call neither waits for the first one nor ends');
  };

  const setUp = async (pair: readonly Flow[]) => {
    const x = await shop();
    const calls: Call[] = [];
    for (const flow of pair) calls.push(await flow(x));
    return { x, calls };
  };
  const inLanes = async <T>(jobs: readonly T[], run: (job: T) => Promise<void>) => {
    const left = [...jobs];
    const lane = async () => {
      for (let job = left.shift(); job !== undefined; job = left.shift()) await run(job);
    };
    await Promise.all(Array.from({ length: lanes }, lane));
  };

  /**
   * One call stands still at a point, the other one runs until it waits for it or has ended, then the first one goes on, or fails when it
   * `breaks`. The two calls are prepared in the order of `pair`; `first` is the index of the one that stands still.
   */
  const collide = async (pair: readonly [Flow, Flow], first: 0 | 1, stop: number, breaks = false) => {
    const { x, calls } = await setUp(pair);
    const a = start(calls[first]!, stop, breaks);
    expect(await a.stands, `point ${stop} is reached`).toBe(true);
    const b = start(calls[1 - first]!);
    const waited = await waitsFor(a.w.pid, b.ended).finally(a.release);
    const [ra, rb] = [await a.ended, await b.ended];
    const results = first === 0 ? [ra, rb] : [rb, ra];
    return { point: a.w.points[stop]!, waited, results, end: await endOf(x, results) };
  };
  /** The calls one after the other, in the order `indexes`; the others are only prepared. */
  const oneByOne = async (flowsToRun: readonly Flow[], indexes: readonly number[]) => {
    const { x, calls } = await setUp(flowsToRun);
    const results = calls.map(() => '-');
    const points: string[][] = calls.map(() => []);
    for (const i of indexes) {
      const c = start(calls[i]!);
      results[i] = await c.ended;
      points[i] = c.w.points;
    }
    return { points, end: await endOf(x, results) };
  };

  /**
   * Two flows against each other: each call in turn stands still right after each of its new locks. Whatever happens, the end has to be
   * that of one of the two calls after the other, or, with `refused`, that of the second one alone while the first is refused with this
   * code. `odd` lists what is not; `waited`, for each of the two, the points where it stood still and the other one waited for it.
   */
  const meet = async (pair: readonly [Flow, Flow], refused?: string) => {
    const serial = await Promise.all([oneByOne(pair, [0, 1]), oneByOne(pair, [1, 0])]);
    if (refused) serial.push(await oneByOne([async (x) => (await pair[0](x), () => Promise.reject(refusal(refused))), pair[1]], [0, 1]));
    const jobs = ([0, 1] as const).flatMap((first) => serial[first]!.points[first]!.flatMap((point, stop) => (point === 'the first audit entry' ? [] : [{ first, stop }])));
    const waited: [string[], string[]] = [[], []]; // by number of the point
    const results = new Set<string>();
    const odd: unknown[] = [];
    await inLanes(jobs, async ({ first, stop }) => {
      const run = await collide(pair, first, stop);
      if (run.waited) waited[first][stop] = run.point;
      results.add(run.results.join(' / '));
      if (serial.some((s) => isDeepStrictEqual(s.end, run.end))) return;
      const unlike = serial.map((s) => Object.keys(s.end).filter((k) => !isDeepStrictEqual(s.end[k], run.end[k])).map((k) => ({ [k]: run.end[k], serial: s.end[k] })));
      odd.push({ first, after: run.point, waited: run.waited, unlike });
    });
    return { runs: jobs.length, waited: waited.map((points) => points.filter(Boolean)), results: [...results].sort(), odd };
  };

  /** Whether one of the calls is seen waiting for another one before all have ended. */
  const seenWaiting = async (calls: readonly (ReturnType<typeof start> | undefined)[], all: Promise<unknown>): Promise<boolean> => {
    let [seen, over] = [false, false];
    void all.then(() => (over = true));
    for (; !over; await sleep(2)) {
      const pids = calls.flatMap((c) => c?.w.pid || []);
      seen ||= (await db.query('SELECT 1 FROM unnest($1::int[]) AS pid WHERE pg_blocking_pids(pid) && $1::int[] LIMIT 1', [pids])).rowCount === 1;
    }
    return seen;
  };

  /**
   * All calls at once, `runs` times; one of them in turn begins 10 to 30 ms before the others. The end has to be that of the same calls one after the other in some order. With `breakAt` one call of
   * a run fails at a point, if it comes that far; that call, and one that is refused with `refused`, has to be as if it had never begun.
   * `overlapping` counts the runs in which two of the calls had a transaction open at the same time, `waiting` those in which one was seen
   * waiting for another.
   */
  const series = async (called: readonly Flow[], runs: number, o: { breakAt?: (run: number) => { call: number; stop: number }; refused?: string } = {}) => {
    const serial = new Map<string, Promise<Record<string, unknown>>>();
    const serialEnd = (order: readonly number[]) => {
      const known = serial.get(order.join()) ?? oneByOne(called, order).then((r) => r.end);
      serial.set(order.join(), known);
      return known;
    };
    const tally: Record<string, number> = {};
    const count = { runs, overlapping: 0, waiting: 0 };
    const odd: unknown[] = [];
    await inLanes([...Array(runs).keys()], async (run) => {
      const { x, calls } = await setUp(called);
      const broken = o.breakAt?.(run);
      const started: ReturnType<typeof start>[] = [];
      const all = Promise.all(
        calls.map(async (call, i) => {
          if (i !== run % calls.length) await sleep(10 + Math.random() * 20);
          const c = (started[i] = broken?.call === i ? start(call, broken.stop, true) : start(call));
          c.release();
          return c.ended;
        }),
      );
      if (await seenWaiting(started, all)) count.waiting++;
      const results = await all;
      const spans = started.map((c) => c.w.open);
      if (spans.some((a, i) => spans.slice(i + 1).some((b) => a.some((s) => b.some((t) => s.from < t.to && t.from < s.to))))) count.overlapping++;
      tally[results.join(' / ')] = (tally[results.join(' / ')] ?? 0) + 1;

      const gone = results.map((r) => r === 'BROKEN_OFF' || r === o.refused);
      const end = await endOf(x, results.map((r, i) => (gone[i] ? '-' : r)));
      // Most likely they came in the order in which their first transactions ended. An order that has been tried already costs nothing.
      const present = [...calls.keys()].filter((i) => !gone[i]).sort((i, j) => (spans[i]![0]?.to ?? 0) - (spans[j]![0]?.to ?? 0));
      const known = ({ order }: { order: number[] }) => Number(serial.has(order.join()));
      for (const { order } of orders(present).sort((a, b) => known(b) - known(a) || a.swapped - b.swapped)) if (isDeepStrictEqual(await serialEnd(order), end)) return;
      odd.push({ run, broken, results, end });
    });
    return { ...count, serial: serial.size, tally, odd };
  };
  return { app: () => h.app, db: () => db, shop, start, flows, waitsFor, collide, oneByOne, meet, series };
}
