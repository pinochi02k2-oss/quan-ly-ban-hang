/**
 * Framework-independent application error. The interface layer maps it to an RFC 9457
 * problem+json response (shared/interface/problem-details.filter.ts).
 */
export type ErrorKind =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'VALIDATION'
  | 'PRECONDITION_FAILED'
  | 'PRECONDITION_REQUIRED'
  | 'RATE_LIMITED';

export interface ValidationIssue {
  path: string;
  message: string;
}

export class AppError extends Error {
  constructor(
    readonly kind: ErrorKind,
    /** Stable, language-neutral code, e.g. INVALID_CREDENTIALS (API_SPECIFICATION.md §3). */
    readonly code: string,
    message?: string,
    readonly details: { issues?: ValidationIssue[]; [key: string]: unknown } = {},
  ) {
    super(message ?? code);
    this.name = 'AppError';
  }
}

export const unauthenticated = (code = 'UNAUTHENTICATED') => new AppError('UNAUTHENTICATED', code);
export const forbidden = (code = 'FORBIDDEN', details?: Record<string, unknown>) => new AppError('FORBIDDEN', code, undefined, details);
export const notFound = () => new AppError('NOT_FOUND', 'NOT_FOUND');
export const conflict = (code: string, details?: Record<string, unknown>) => new AppError('CONFLICT', code, undefined, details);
export const invalid = (code: string, details?: Record<string, unknown>) => new AppError('VALIDATION', code, undefined, details);
