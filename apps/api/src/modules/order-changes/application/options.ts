import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { AppError, conflict, notFound } from '../../../shared/application/errors';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { VersionOutlook, type Outlook } from '../../exports/application/version-outlook';
import { ApplyOrderChange } from '../../orders/application/apply-change';
import { OrderCancellation } from '../../orders/application/cancel';
import { OrderService } from '../../orders/application/order-service';
import { OrderRepository, type CancelLock, type OrderRow } from '../../orders/application/ports';
import { OrderParcels, type OrderParcel } from '../../shipping/application/parcel';
import { cancelRefusal, type StateNow } from '../domain/cancellation';
import { PARTS, waysBack, type Part } from '../domain/change';
import { stateOf } from './cancellation-standing';
import { ChangeRequestDesk } from './desk';
import { ChangeSituation, assertAllowed, type Situation } from './situation';

/** The refusal that somebody would get now. */
export interface Obstacle {
  code: string;
  details: Record<string, unknown>;
}

export interface PartOption {
  part: Part;
  /** Why this part cannot be changed now. For less of a product the parcel may also need the statement about the pickup. */
  obstacle: Obstacle | null;
  /**
   * The carrier did not carry out the last change of this part, and it can go back to what the parcel holds, the `before` of this request:
   * alone, or together with another part that can.
   */
  undoOf: string | null;
}

export interface OrderOptions {
  /** A carrier has the order or may have it, or a hold on it is open: whatever it says changes only by a request (ADR-016 §3.3 point 4). */
  locked: boolean;
  onHold: boolean;
  /** Null when no carrier has the order. Only the state is there when nobody can tell (UNKNOWN). LSC hears nothing about a parcel that is not `tracked`. */
  parcel: { state: StateNow; carrierCode: string | null; waybill: string | null; codSent: string | null; tracked: boolean } | null;
  openRequestId: string | null;
  /** While the order is not `locked`: what a change of it does to the export versions of its livestream. */
  versions: Outlook;
  /** `parts` is empty when a request is not possible at all. */
  change: { obstacle: Obstacle | null; parts: PartOption[] };
  /** `direct`: the order can be cancelled itself. Otherwise it takes a request. */
  cancel: { direct: boolean; obstacle: Obstacle | null };
}

const shown = (p: OrderParcel): OrderOptions['parcel'] => {
  if (p.kind === 'NONE') return null;
  const state = stateOf(p);
  if (p.kind === 'UNKNOWN') return { state, carrierCode: null, waybill: null, codSent: null, tracked: true };
  const { carrierCode, codSent } = p;
  return p.kind === 'FAILED' ? { state, carrierCode, waybill: null, codSent, tracked: true } : { state, carrierCode, waybill: p.waybill, codSent, tracked: p.tracked };
};

/** Runs the checks of a use case and gives the refusal as an answer. */
async function obstacleOf(checks: () => void | Promise<void>): Promise<Obstacle | null> {
  try {
    await checks();
    return null;
  } catch (e) {
    if (e instanceof AppError) return { code: e.code, details: e.details };
    throw e;
  }
}

/**
 * What staff can do with an order at this moment and why not, for the screens (step E4 of 11.E). It asks the same questions in the same order
 * as the use cases, which decide again under the lock of the order. It holds nothing about the buyer, and does not say that one was erased.
 */
@Injectable()
export class ReadOrderOptions {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
    private readonly cancellation: OrderCancellation,
    private readonly parcels: OrderParcels,
    private readonly desk: ChangeRequestDesk,
    private readonly situation: ChangeSituation,
    private readonly apply: ApplyOrderChange,
    private readonly outlook: VersionOutlook,
  ) {}

  execute(auth: AuthContext, orderId: string): Promise<OrderOptions> {
    return this.tx.inTenant(auth, async (t) => {
      const o = await this.orders.getOrder(t, orderId);
      if (!o) throw notFound();
      const lock = await this.orders.cancelLock(t, orderId);
      return {
        locked: (await this.orders.lockedOrders(t, [orderId])).has(orderId),
        onHold: await this.parcels.onHold(t, orderId),
        parcel: shown(await this.parcels.of(t, orderId)),
        openRequestId: lock.requestId,
        versions: await this.outlook.of(t, o),
        change: await this.change(t, auth, o),
        cancel: { direct: !lock.locked, obstacle: await obstacleOf(() => this.checkCancel(t, o, lock)) },
      };
    });
  }

  private async change(t: Tx, auth: AuthContext, o: OrderRow): Promise<OrderOptions['change']> {
    let s!: Situation;
    const obstacle = await obstacleOf(async () => {
      this.service.assertMutable(o);
      s = await this.situation.read(t, auth, o);
      await this.desk.assertNoneOpen(t, o.id);
    });
    if (obstacle) return { obstacle, parts: [] };
    const back = await this.back(t, o, s);
    const parts: PartOption[] = [];
    for (const part of PARTS) parts.push({ part, obstacle: await this.refusalOf(s, [part], []), undoOf: back.has(part) ? s.basis[part] : null });
    return { obstacle: parts.some((p) => p.obstacle === null || p.undoOf !== null) ? null : parts[0]!.obstacle, parts };
  }

  private refusalOf(s: Situation, parts: Part[], undoParts: Part[]): Promise<Obstacle | null> {
    return obstacleOf(() => this.situation.check(s, { parts, undoParts, noPickupStated: true }));
  }

  /** The parts that some request could take back. A stock that is short for it is no reason to say nothing: the request is refused then. */
  private async back(t: Tx, o: OrderRow, s: Situation): Promise<Set<Part>> {
    const open: Part[] = [];
    for (const part of PARTS) if (s.basis[part] !== 'ORDER' && (await this.refusalOf(s, [], [part])) === null) open.push(part);
    const back = new Set<Part>();
    for (const { undoParts, proposal } of waysBack(open, s.now, s.held)) {
      const refused = await obstacleOf(async () => void (await this.apply.codWith(t, o, s.items, proposal)));
      if (!refused || refused.code === 'INSUFFICIENT_STOCK') for (const part of undoParts) back.add(part);
    }
    return back;
  }

  private async checkCancel(t: Tx, o: OrderRow, lock: CancelLock): Promise<void> {
    this.service.assertMutable(o);
    if (lock.locked) {
      const { state } = await this.situation.parcel(t, o.id);
      await this.desk.assertNoneOpen(t, o.id);
      return assertAllowed(cancelRefusal(state));
    }
    if (lock.requestId) throw conflict('CHANGE_REQUEST_OPEN', { changeRequestId: lock.requestId });
    const held = await this.cancellation.moneyHeld(t, o);
    if (held) throw conflict('ORDER_HAS_PAYMENTS', held);
  }
}
