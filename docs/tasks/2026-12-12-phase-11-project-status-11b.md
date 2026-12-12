# Task Record — PROJECT_STATUS.md brought up to date for Phase 11.B

## Founder decision
- Plan approved 2026-12-12 ("Duyệt theo đề xuất", Q1–Q4): five sections only (header, Phase 11 gate paragraph, tracker row, debt/risks, next steps); Phase 11 stated as "in progress, not accepted"; the stated limits go into the debt section; one `HANDOFF.md` question afterwards. The "Test results" table was not touched.

## What changed
- `PROJECT_STATUS.md` only (documentation; no code, migration or route). It said "Phase 11: design stage; no phase plan approved" and was dated 2026-12-10, while 11.B.1 to 13a, ROL-36 and STP-08 were merged.
- Each PR number was taken from `git log --merges origin/main`; the gate numbers (67 ✅ of 71, 4 open) from the STP-08 Task Record; the local counts (db 283, API 867 with 6 skipped, web 6) from the last local `npm run ci`.

## Limits
- The PR numbers of 11.B.10 (#85) and the gate evidence packages (#80–#89) follow the branch names; the Task Records are the primary evidence.
- No acceptance of Phase 11 or of 11.B is claimed; the R-13 switch stays off.

## Local CI
- `npm run ci` exit 0 before and after the review fixes (db 283, API 867 passed with 6 skipped, web 6).

## Reviews
- Separate-context review (Sonnet), facts checked against `git log`, migrations, TEST_STRATEGY and the code: "Ready after fixes", no HIGH. PR numbers, migrations, gate arithmetic and the R-13 switch were confirmed. Fixed: migration 0051 named for 11.B.11; ONE-13, ONE-18 and ONE-22 described as partly executed, ONE-06 as not started; the lookups item says the topic and CLI exist and only the schedule is unbuilt; hold evidence is written but not read back; #85 noted as also 11.B.10. Not changed: some TEST_STRATEGY rows still say "GitHub CI not yet run" (written before merge).
