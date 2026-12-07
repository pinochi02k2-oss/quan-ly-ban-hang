import { AppError } from './errors';

export interface RateDecision {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

/** Fixed-window counter (SECURITY_AND_PRIVACY.md §3.1). Redis-backed in production, in-memory otherwise. */
export abstract class RateLimiter {
  /** Records one hit and reports whether it is within `limit` for the current window. */
  abstract hit(key: string, limit: number, windowSeconds: number): Promise<RateDecision>;
  /** Current count without recording a hit. */
  abstract peek(key: string, windowSeconds: number): Promise<RateDecision & { limitUnknown: true }>;
  abstract reset(key: string): Promise<void>;
}

export const rateLimited = (retryAfterSeconds: number) =>
  new AppError('RATE_LIMITED', 'RATE_LIMITED', 'Too many attempts', { retryAfterSeconds });

/** Login / MFA policy (SECURITY_AND_PRIVACY.md §3.1). */
export const AUTH_LIMITS = {
  loginPerAccount: { limit: 10, windowSeconds: 15 * 60 },
  loginPerIp: { limit: 50, windowSeconds: 15 * 60 },
  mfaPerUser: { limit: 5, windowSeconds: 15 * 60 },
  /** Per user and per enrolment route (begin, activate). Keyed by user, not IP: the web BFF calls the API from one address (STP-10). */
  enrollmentPerUser: { limit: 30, windowSeconds: 60 },
} as const;
