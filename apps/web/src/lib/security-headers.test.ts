import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy } from './security-headers';

describe('content security policy (SR-01)', () => {
  it('allows only same-origin content, no frames or objects; eval only outside production', () => {
    const prod = contentSecurityPolicy(true);
    expect(prod).toContain("default-src 'self'");
    expect(prod).toContain("frame-ancestors 'none'");
    expect(prod).toContain("object-src 'none'");
    expect(prod).toContain("form-action 'self'");
    expect(prod).not.toContain('unsafe-eval');
    expect(prod).not.toMatch(/https?:\/\//); // no third-party origins
    expect(contentSecurityPolicy(false)).toContain("'unsafe-eval'");
  });
});
