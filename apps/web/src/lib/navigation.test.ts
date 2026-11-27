import { describe, expect, it } from 'vitest';
import { buildNavigation } from './navigation';

describe('role-based navigation', () => {
  it('NAV-01 shows only what the permissions allow', () => {
    expect(buildNavigation([], { isOperator: false }).map((i) => i.href)).toEqual(['/app']);
    expect(buildNavigation(['members.read'], { isOperator: false }).map((i) => i.href)).toEqual(['/app', '/app/members']);
    expect(buildNavigation(['members.read', 'audit.read'], { isOperator: true }).map((i) => i.href)).toEqual(['/app', '/app/members', '/app/audit', '/app/ops']);
  });

  it('NAV-02 the operations console appears only for operators', () => {
    expect(buildNavigation(['members.read', 'audit.read', 'analytics.read'], { isOperator: false }).some((i) => i.href === '/app/ops')).toBe(false);
  });
});
