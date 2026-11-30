# K1a shake-down — NOT EVIDENCE

Declared 2026-11-29T14:28:07Z, before the run. Approved by the founder in the conversation ("Cho chạy thử"), step 2 of phase-11-k1a-rerun-proposal.md.
Its output supports no R result, no acceptance and no citation. Nothing in it is classified.

- Commit: e0b168cb8d43be674cb87f30d144b2e3f8e94e1f; uncommitted: apps/web/next-env.d.ts, package.json
- Wrapper: run.sh, SHA-256 f35cf73aff3c8ae61bab275cb848ee8e685ef4c52dce10283d9a9fc0d490098e
- Command: run.sh --run (k1a once, temporary database, PostgreSQL 16.16)
- Purpose: see that the edited test executes and that the log carries the new fields and marks

## After the run (technical record only)
Wrapper exit 0; 1 test passed; server 16.16; no NOT MEASURED, no NOT REACHED; no postgres process left; log SHA-256 1ea6ab5113ccc9016ce0ce291e0e185cc294b5f3fadd3cb970966c397f708868
Form of the log: four readings with all seven fields, one reading connection (Q-CONN measured; application_name empty), 21 marks in the planned order, two business-state lines. Several marks share one millisecond: their order is carried by `seq`.
No classification is made and no value of L1-L3 is compared.
