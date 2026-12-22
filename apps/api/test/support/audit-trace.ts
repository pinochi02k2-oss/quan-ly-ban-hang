import { expect } from 'vitest';

/** The key that PgAuditLog adds to `data` for a row written by an HTTP request (ADR-022 WO-2, 11.H.2a). */
export const FROM_REQUEST = { _trace: { id: expect.stringMatching(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/) as string, eventId: null } };
