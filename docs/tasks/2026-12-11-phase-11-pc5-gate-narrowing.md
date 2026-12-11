# Task Record — PC-5 gate scope narrowed (2026-12-11)

## Founder decision
- On 2026-12-11 the founder reviewed the TRN-06 gate and chose **option A**: "theo đề xuất của em", then "Duyệt theo đề xuất" to the plan.
- Option B (moving ONE-06, the restore drill, to the deployment gate) was offered and **not** chosen.
- The hold resolution (STP-01) stays in the gate.

## What changed
- **ADR-016:** a new section, "Amendment of 2026-12-11: scope of the PC-5 gate" (G-1 … G-4), in §3.6, and a note on the PC-5 line in §3.7.
- **TEST_STRATEGY:** the TRN-06 row states the gate scope. The eight X-1 rows keep their text and 📝 status.
- **`apps/api/test/submission-channel.test.ts` (TRN-06):**
  - It leaves out exactly ROL-30 … ROL-34 and ROL-37 … ROL-39. ROL-36 (Z-2, audit of system role changes) stays in the gate, found generic by the review.
  - It fails if that list of left-out rows is not what the table holds.
  - The minimum gate size is now 71.
- **`r13-switch.ts`:** the comment states the new scope.
- **No code behaviour changed.** `R13_SWITCHED_ON` stays `false`. No migration.

## Gate after the change
- 71 rows in the gate: 45 ✅ and 26 not yet ✅ (ROL-36 is the added open row).

## Local CI
- First run (before the review fixes): exit 0; db 283/283; API 800 passed, 6 skipped, 82 files; web 6/6.
- **Second run, after the review fixes: exit 0.** db 283/283; API 800 passed, 6 skipped, 82 files; web 6/6.

## Reviews
- **AI review** (separate context, model Sonnet; read-only; ran no tests). Not Human Review.
- **Verdict: Ready after fixes.** No HIGH finding. The review confirmed the test is not vacuous, the counts, and that ROL-35 and ROL-01 … ROL-29 stay in the gate.
- **MEDIUM, fixed:** ROL-36 (Z-2) is not an X-1 row. It audits role changes by the system, including the carrier roles. It stays in the gate, so **eight** rows leave, not nine (stricter than the plan the founder approved).
- **MEDIUM, not changed:** the appendix `ADR-016-history.md` keeps the old PC-5 text. It is a frozen history.
- **LOW, fixed:**
  - the TRN-06 row is restamped;
  - the `r13-switch.ts` comment is wrapped;
  - G-3 says that nothing enforces the X-1 acceptance in code.
- **LOW, stated:** HANDOFF.md lines about the gate are stale until the founder agrees to update it.
- The fixes were not reviewed again.
