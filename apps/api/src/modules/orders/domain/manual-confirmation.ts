import type { AuthContext } from '../../../shared/domain/auth-context';

export type ConfirmerRefusal = 'OPERATOR_NOT_ALLOWED' | 'CONFIRMER_ROLE_MISSING' | 'CONFIRMER_NOT_ELIGIBLE';

/**
 * Why somebody may not confirm an order by hand, or null when they may (ADR-016 §3.6: X-1, Y-4, Z-3, W-4). Pure. `orders.confirm` comes
 * only with the role `order_confirmer`; whoever has it must also be able to change orders at this moment. No operator may, whatever
 * was delegated to them. Who made or changed the order does not matter. The permissions are those of the moment when the request began, as
 * for every ordinary operation; the lock on the roles (O-21) is for the operations of the carrier roles.
 */
export function confirmerRefusal(auth: Pick<AuthContext, 'actor' | 'permissions'>): ConfirmerRefusal | null {
  if (auth.actor.kind === 'operator') return 'OPERATOR_NOT_ALLOWED';
  if (!auth.permissions.has('orders.confirm')) return 'CONFIRMER_ROLE_MISSING';
  if (!auth.permissions.has('orders.manage')) return 'CONFIRMER_NOT_ELIGIBLE';
  return null;
}
