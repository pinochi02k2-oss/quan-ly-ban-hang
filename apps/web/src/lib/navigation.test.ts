import { describe, expect, it } from 'vitest';
import { buildNavigation } from './navigation';

describe('role-based navigation', () => {
  it('NAV-01 shows only what the permissions allow', () => {
    expect(buildNavigation([], { isOperator: false }).map((i) => i.href)).toEqual(['/app', '/app/notifications']);
    expect(buildNavigation(['members.read'], { isOperator: false }).map((i) => i.href)).toEqual(['/app', '/app/notifications', '/app/members']);
    expect(buildNavigation(['members.read', 'audit.read'], { isOperator: true }).map((i) => i.href)).toEqual(['/app', '/app/notifications', '/app/members', '/app/audit', '/app/ops']);
  });

  it('NAV-03 the approval inbox needs batches.read (approving itself needs batches.approve, enforced by the API)', () => {
    expect(buildNavigation(['batches.read'], { isOperator: false }).map((i) => i.href)).toEqual(['/app', '/app/notifications', '/app/batches']);
  });

  it('NAV-04 the orders and the requests about them need orders.read (the hold of an order and the decision about a request need their own permission, enforced by the API)', () => {
    expect(buildNavigation(['orders.read'], { isOperator: false }).map((i) => i.href)).toEqual(['/app', '/app/notifications', '/app/orders', '/app/change-requests']);
  });

  it('NAV-05 the two reconciliation lists need the permission of their API route (shipments.dispatch; shipments.reconciliation.read_evidence)', () => {
    expect(buildNavigation(['shipments.dispatch'], { isOperator: false }).map((i) => i.href)).toEqual(['/app', '/app/notifications', '/app/carrier-reconciliation']);
    expect(buildNavigation(['shipments.reconciliation.read_evidence'], { isOperator: false }).map((i) => i.href)).toEqual(['/app', '/app/notifications', '/app/order-holds']);
  });

  it('NAV-06 the comments that wait for a person need orders.manage, as the API route does', () => {
    expect(buildNavigation(['orders.manage'], { isOperator: false }).map((i) => i.href)).toEqual(['/app', '/app/notifications', '/app/review-queue']);
  });

  it('NAV-07 goods, livestreams and the settings need the permission of their API routes', () => {
    for (const [permission, href] of [['live.manage', '/app/livestreams'], ['catalog.read', '/app/goods'], ['integrations.manage', '/app/shop-settings']] as const)
      expect(buildNavigation([permission], { isOperator: false }).map((i) => i.href)).toEqual(['/app', '/app/notifications', href]);
  });

  it('NAV-02 the operations console appears only for operators', () => {
    expect(buildNavigation(['members.read', 'audit.read', 'analytics.read'], { isOperator: false }).some((i) => i.href === '/app/ops')).toBe(false);
  });
});
