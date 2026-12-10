import { z } from 'zod';

/** Y-3: every role change carries a reason, kept in the audit record. */
export const roleChangeReason = z.string().trim().min(3).max(500);

/** One dedicated carrier role and the reason (ADR-016 O-20, O-33; Phase 11 step 11.B.2). */
export const dedicatedRoleBody = z.object({ role: z.string().min(1).max(63), reason: roleChangeReason });
