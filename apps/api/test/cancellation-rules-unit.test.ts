import { describe, expect, it } from 'vitest';
import {
  CANCELLATION_FAILURES,
  blocksRefund,
  cancelRefusal,
  outcomeRefusal,
  standingOf,
  waitsFor,
  type CancellationOutcome,
  type Standing,
  type StateNow,
} from '../src/modules/order-changes/domain/cancellation';
import { PARCEL_STATES, type ParcelState } from '../src/modules/order-changes/domain/change';
import { SHIPMENT_STATUSES, classifyEvent, pickedUp } from '../src/modules/shipping/domain/tracking';

const FROM_PICKUP_ON: ParcelState[] = ['PICKED_UP', 'IN_TRANSIT', 'AT_DELIVERY_HUB', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED', 'RETURNING'];

/** The rules about cancelling an order that a carrier has (ADR-016 §3.3 and §3.10, 11.E-B3 to B6, B12, B13, B15, B16), without a database. */
describe('CHG-26 when a cancellation can be asked for and approved', () => {
  it('B-3, B-12 before the pickup, after the parcel ended, and after a sending that failed for certain; never on its way or delivered', () => {
    const answers = Object.fromEntries(PARCEL_STATES.map((s) => [s, cancelRefusal(s)?.code ?? 'yes']));
    expect(answers).toEqual({
      ...Object.fromEntries(['SENDING_FAILED', 'CREATED', 'PICKUP_PENDING', 'CANCELLED', 'RETURNED'].map((s) => [s, 'yes'])),
      ...Object.fromEntries(FROM_PICKUP_ON.map((s) => [s, 'CANCEL_NOT_POSSIBLE_AFTER_PICKUP'])),
      NO_SHIPMENT: 'SHIPMENT_NOT_READY',
    });
    expect(cancelRefusal('IN_TRANSIT')).toEqual({ kind: 'conflict', code: 'CANCEL_NOT_POSSIBLE_AFTER_PICKUP', details: { parcelState: 'IN_TRANSIT' } });
  });
});

describe('CHG-30 where an approved cancellation stands', () => {
  it('at the carrier until somebody cancels the parcel there; ended without a parcel or with a cancelled one; moved from the pickup on', () => {
    for (const s of ['NO_SHIPMENT', 'UNKNOWN', 'CREATED', 'PICKUP_PENDING'] as const) expect(standingOf(s, false), s).toBe('AT_CARRIER');
    for (const s of ['NO_PARCEL', 'SENDING_FAILED', 'CANCELLED'] as const) expect(standingOf(s, false), s).toBe('ENDED');
    for (const s of FROM_PICKUP_ON) for (const returned of [true, false]) expect(standingOf(s, returned), s).toBe('MOVED');
  });

  it('a parcel that came back has ended only when the request is about exactly that; otherwise it was picked up in the middle of the request (3d)', () => {
    expect(standingOf('RETURNED', true)).toBe('ENDED');
    expect(standingOf('RETURNED', false)).toBe('MOVED');
  });

  it('it waits for the portal or the answer of the carrier, then for a hold, another parcel and the refund, one after the other', () => {
    const free = { standing: 'ENDED' as Standing, unanswered: false, onHold: false, othersMoving: false, moneyHeld: false };
    const all = { ...free, onHold: true, othersMoving: true, moneyHeld: true };
    expect(waitsFor({ ...all, standing: 'AT_CARRIER' })).toBe('PORTAL');
    expect(waitsFor({ ...all, standing: 'AT_CARRIER', unanswered: true })).toBe('CARRIER');
    expect(waitsFor(all)).toBe('HOLD');
    expect(waitsFor({ ...all, onHold: false })).toBe('CARRIER');
    expect(waitsFor({ ...all, onHold: false, othersMoving: false })).toBe('REFUND');
    expect(waitsFor(free)).toBeNull();
    expect(waitsFor({ ...all, standing: 'MOVED' })).toBeNull(); // nothing to wait for: the request fails
  });
});

describe('CHG-11 U-1, U-4, U-5, B-3, B-15, B-16 when money can go back while a cancellation is open', () => {
  const YES_NO = [true, false];
  const others = YES_NO.flatMap((onHold) => YES_NO.map((othersMoving) => ({ onHold, othersMoving })));

  it('not before the parcel was cancelled or came back; without a parcel not before the approval; never while a hold is open or another parcel is moving', () => {
    for (const approved of YES_NO)
      for (const other of others) {
        const blocked = (state: StateNow) => blocksRefund({ state, approved, ...other });
        const more = other.onHold || other.othersMoving;
        for (const s of ['UNKNOWN', 'NO_SHIPMENT', 'CREATED', 'PICKUP_PENDING', ...FROM_PICKUP_ON] as const) expect(blocked(s), s).toBe(true);
        for (const s of ['CANCELLED', 'RETURNED'] as const) expect(blocked(s), s).toBe(more);
        for (const s of ['SENDING_FAILED', 'NO_PARCEL'] as const) expect(blocked(s), s).toBe(!approved || more);
      }
  });

  it('B-16 an approved cancellation says that it waits for the refund exactly when the money can go back', () => {
    const seen = new Set<string>();
    for (const state of [...PARCEL_STATES, 'NO_PARCEL', 'UNKNOWN'] as const)
      for (const returned of YES_NO)
        for (const other of others) {
          const standing = standingOf(state, returned);
          if (standing === 'MOVED') continue; // it fails, and does not wait for anything
          const waits = waitsFor({ standing, unanswered: false, moneyHeld: true, ...other });
          seen.add(String(waits));
          expect(blocksRefund({ state, approved: true, ...other }), `${state} ${JSON.stringify(other)}`).toBe(waits !== 'REFUND');
        }
    expect([...seen].sort()).toEqual(['CARRIER', 'HOLD', 'PORTAL', 'REFUND']);
  });
});

describe('CHG-27 B-6, B-10, B-12 what somebody may record about an approved cancellation', () => {
  const at = (state: StateNow, more: Partial<Parameters<typeof outcomeRefusal>[1]> = {}) => ({ state, standing: standingOf(state, true), tracked: true, pickupReported: false, moneyHeld: true, ...more });
  const code = (o: CancellationOutcome, p: Parameters<typeof outcomeRefusal>[1]) => outcomeRefusal(o, p)?.code ?? 'yes';
  const cancelled: CancellationOutcome = { outcome: 'SUCCEEDED', parcelEnd: 'CANCELLED' };
  const returned: CancellationOutcome = { outcome: 'SUCCEEDED', parcelEnd: 'RETURNED' };
  const failed = (reason: (typeof CANCELLATION_FAILURES)[number]): CancellationOutcome => ({ outcome: 'FAILED', reason });
  const ABOUT_THE_PORTAL = [cancelled, returned, { outcome: 'UNKNOWN' } as const, ...(['REFUSED', 'NOT_SUPPORTED', 'AFTER_PICKUP'] as const).map(failed)];

  it('what happened on the portal, while the parcel is at the carrier and was not picked up', () => {
    for (const state of ['CREATED', 'PICKUP_PENDING'] as const) for (const o of ABOUT_THE_PORTAL.filter((x) => x !== returned)) expect(code(o, at(state)), JSON.stringify(o)).toBe('yes');
    for (const o of ABOUT_THE_PORTAL) {
      for (const state of FROM_PICKUP_ON) expect(outcomeRefusal(o, at(state)), state).toEqual({ kind: 'conflict', code: 'CANCEL_NOT_POSSIBLE_AFTER_PICKUP', details: { parcelState: state } });
      for (const state of ['CANCELLED', 'RETURNED', 'SENDING_FAILED', 'NO_PARCEL'] as const) expect(outcomeRefusal(o, at(state)), state).toEqual({ kind: 'conflict', code: 'NOTHING_ON_PORTAL', details: { parcelState: state } });
    }
  });

  it('an end only for a parcel that is there and of which no report says that it was picked up; a return only without tracking', () => {
    for (const o of [cancelled, returned]) {
      expect(code(o, at('CREATED', { tracked: false }))).toBe('yes');
      for (const state of ['NO_SHIPMENT', 'UNKNOWN'] as const) expect(code(o, at(state, { tracked: false })), state).toBe('SHIPMENT_NOT_READY');
      expect(code(o, at('CREATED', { tracked: false, pickupReported: true }))).toBe('CANCEL_NOT_POSSIBLE_AFTER_PICKUP');
    }
    expect(code(returned, at('CREATED'))).toBe('PARCEL_IS_TRACKED');
    expect(code(failed('AFTER_PICKUP'), at('CREATED', { pickupReported: true }))).toBe('yes');
  });

  it('nobody cancelled it: always. The shop keeps the money: when there is some, and nothing at the carrier any more', () => {
    for (const state of [...PARCEL_STATES, 'NO_PARCEL', 'UNKNOWN'] as const) {
      expect(code(failed('NOT_CARRIED_OUT'), at(state)), state).toBe('yes');
      const ended = ['CANCELLED', 'RETURNED', 'SENDING_FAILED', 'NO_PARCEL'].includes(state);
      expect(code(failed('MONEY_KEPT'), at(state)), state).toBe(ended ? 'yes' : 'PARCEL_NOT_ENDED');
      expect(code(failed('MONEY_KEPT'), at(state, { moneyHeld: false })), state).toBe(ended ? 'NO_MONEY_HELD' : 'PARCEL_NOT_ENDED');
    }
  });
});

describe('CHG-28 B-4 a parcel whose end a person recorded', () => {
  const at = (min: number) => new Date(Date.UTC(2026, 11, 26, 1, min));
  const [event, recorded] = [at(10), at(20)];

  it('takes every state from the pickup on, whatever time the report carries; the same end again is no change', () => {
    expect(SHIPMENT_STATUSES.filter(pickedUp).sort()).toEqual([...FROM_PICKUP_ON, 'RETURNED'].sort());
    for (const s of SHIPMENT_STATUSES.filter(pickedUp))
      for (const min of [1, 15, 30]) {
        expect(classifyEvent('CANCELLED', event, s, at(min), recorded), `${s} at ${min}`).toBe('APPLIED');
        expect(classifyEvent('CANCELLED', event, s, at(min)), `${s} at ${min}, confirmed`).not.toBe('APPLIED');
      }
    expect(classifyEvent('CANCELLED', event, 'CANCELLED', at(30), recorded)).toBe('NO_CHANGE');
  });

  it('a report from before the pickup is history when it is older than the record, and something to look at when it is newer', () => {
    for (const s of ['CREATED', 'PICKUP_PENDING'] as const) {
      for (const min of [1, 15]) expect(classifyEvent('CANCELLED', event, s, at(min), recorded), `${s} at ${min}`).toBe('OUT_OF_ORDER');
      expect(classifyEvent('CANCELLED', null, s, at(15), recorded)).toBe('OUT_OF_ORDER');
      expect(classifyEvent('CANCELLED', event, s, at(30), recorded)).toBe('INVALID_TRANSITION');
    }
    expect(classifyEvent('CANCELLED', event, null, at(30), recorded)).toBe('UNKNOWN_STATUS');
  });

  it('one that came back by hand is final: nobody reports about it any more', () => {
    for (const s of SHIPMENT_STATUSES.filter((x) => x !== 'RETURNED')) expect(classifyEvent('RETURNED', null, s, at(30), recorded), s).toBe('INVALID_TRANSITION');
  });
});
