import { Injectable } from '@nestjs/common';

/**
 * The R-13 switch (ADR-016 §3.4, §3.7 O-30, PC-5; Phase 11 step 11.B.4). R-13 (one submission channel per version, the
 * File B start, the carrier resolution) is switched on only after O-20, O-22 and the anti-duplicate suites ONE-01 …
 * ONE-30, STP and ROL (except the eight rows of the two X-1 roles, ADR-016 amendment of 2026-12-11) all pass.
 * It is a code constant, never configuration: changing it is a reviewed code change, and
 * TRN-06 in test/submission-channel.test.ts fails while it is true and any row of the amended gate in docs/TEST_STRATEGY.md is not ✅.
 */
export const R13_SWITCHED_ON = false;

/**
 * The switch as a provider, so that the channel rules can be exercised by tests that turn it on for one test (they set
 * `on` on this instance and restore it). Production code never writes `on`.
 */
@Injectable()
export class R13Switch {
  on: boolean = R13_SWITCHED_ON;
}
