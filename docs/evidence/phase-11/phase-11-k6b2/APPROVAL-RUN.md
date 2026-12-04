# Approval of the K6b-2 main run

Recorded 2026-11-29 22:46:00 +0700, before the run, by the coding agent.

- Question: "Bạn phê duyệt PRE-RUN 90455999… và run.sh 4c1880c2…, cho chạy một lượt chính K6b-2 chứ?"
- Founder's reply, in the conversation: "Duyệt và chạy", 2026-11-29 22:45:48 +07 (session transcript; no signature or other authentication)
- PRE-RUN.md approved, SHA-256 9045599925eb690e14e5b3105fff884881f074686fe06798ba9c164f1aab1817
- run.sh approved, SHA-256 4c1880c28ccebe52d34ecc15634fe8612b08b4d08b04dc9766ab6a63e184d5ea (body without the PRERUN_SHA line: ded00b9c951e57ca75482209b7ec09ed779ccd97cb2264cd7608818030bb5d08)
- One main run of K6b-2 on commit cad57187e62ec16a86b817cd7829225b125342cc, PostgreSQL 16
- Checked by hand now, as PRE-RUN section 3 says (the wrapper does not): PRE-RUN-DRAFT.md ee87c529…021a, PRE-RUN-10-12.md de930eed…f457, base PRE-RUN e10c71cc…8a90, APPROVAL.md eff25581…0a28, APPROVAL-10-11.md 37c93732…ea9d: all match
- Not included: acceptance of any evidence, K4–K6 as a package, citation in ADR-016, C tests, Phase 11, push, a repeated run
- Known when approved: the wrapper's rejection paths were not exercised; whether E comes out NO_INTENT had not been looked at
