# Decisions and actions that are the founder's (not code)

Prepared 2026-12-17 from `PROJECT_STATUS.md` ("Founder actions outstanding"), `docs/DEPLOYMENT_AND_OPERATIONS.md` §10, `HANDOFF.md` and the work of 2026-12-12 to 2026-12-17. It decides nothing; each line says what is needed, why it blocks, and what the agent can prepare. Nothing here has been done.

## A. Needed before any real data or a first deployment (all outside the repository)
| # | Decision or action | Blocks | The agent can prepare |
|---|---|---|---|
| A1 | **Hosting** (after legal advice): managed PostgreSQL with point-in-time recovery, Redis, object storage, secret manager | every item below; also gives the real KMS (ADR-014) and the write-once audit anchor store (ADR-015) | a comparison of options against the requirements in DEPLOYMENT_AND_OPERATIONS §10; nothing is chosen or bought by the agent |
| A2 | **Vietnamese counsel** sign-off: privacy notice, consent wording, retention periods, cross-border transfer. Counsel also gets the seven open points about buyer data in [STEP_11I_DESIGN](phase-12/STEP_11I_DESIGN.md) §11; whether one of them has to be answered before real data is not decided | any real customer data | the drafts already in `docs/` and the list of open questions |
| A3 | **External penetration test vendor** | production | the scope document (internal review SR-01.. is done, `PHASE_10_REPORT.md`) |
| A4 | **Staging environment** (E2E, load, chaos and restore jobs run there) | A5, the restore drill (ONE-06), the first real carrier test | the job definitions already in CI. **Founder decisions 2026-12-18:** staging on **AWS, region Sydney** (Singapore needed "advanced features", which remove the 150 USD hard spending limit) with managed services (`docs/STAGING_OPTIONS.md`, option A); HTTPS through CloudFront's default address (no own domain yet); PostgreSQL 16 self-run on EC2 with WAL archiving to S3 instead of RDS, because ADR-018 needs a real superuser; the agent writes the container images and the infrastructure code and checks them on CI only. Creating the AWS account, payment, and every `apply` or deployment stay with the founder |
| A5 | **Independent human review of migration `0040`** (founder decision 2026-12-10: required before any database with real data) | any database with real data | the review pack in `docs/evidence/` (not committed) |
| A6 | **Terms of service** that let LSC erase a buyer for a shop that has not answered for 48 hours (question 6 of STEP_11I_DESIGN, accepted 2027-01-01; the founder writes them) | step I5 of 11.I only. Until a shop has accepted such terms, LSC reminds it and erases nothing for it | a list of what the terms have to cover |

## B. Carrier and money (closing 8.7)
| # | Decision or action | Blocks |
|---|---|---|
| B1 | Choose the first carrier (GHN or GHTK) | everything real about shipping |
| B2 | Provide a **sandbox account** and send its File B sample, a portal result file and a COD remittance statement | the real adapter; also whether a verified absence-lookup declaration (E-4) can exist for that carrier, which decides whether a person may ever record "absent" for it (W-2) |
| B3 | Sample bank statements; check the VietQR code in three banking apps; (optional) Meta Business Verification | pilot payments |
| B4 | Check the administrative dataset against Decision 19/2025 | address validation |

## C. Product decisions still open
Plans and prices; whether the order limit is soft or hard; the AI provider; the messaging channel.

## D. Phase 11 decisions that arose from this work
| # | Decision | Notes |
|---|---|---|
| D1 | **Turn on the R-13 switch** (`R13_SWITCHED_ON`, code constant, currently `false`) | Until it is on, File B start answers 409 `FILE_B_START_NOT_ENABLED` and the web screen says so. The gate TRN-06 has 71 rows, all done (several with limits) as of 2026-12-18; ONE-06 ran locally with made-up data, not on staging (D3). **Founder decision 2026-12-18: keep the switch off** until the ONE-06 drill has also run on staging with a realistic data set (A4). Turning it on is also a change to the production behaviour of imports (API and File B channels are exclusive). |
| D2 | **Who runs the `carrier.lookups_due` job and with which credentials** | The CLI needs `DATABASE_ADMIN_URL` (a superuser connection string) only to list the shops. The role `lsc_app` cannot list shops by design (RLS `tenant_self` on `tenants`), and the same holds for `audit-anchor` and `audit-verify`. Recommended: keep the connection string on a dedicated locked-down host with its secret in the secret store. The alternatives weaken or change the tenancy design: a `SECURITY DEFINER` function listing every shop for `lsc_app` re-opens shop enumeration to the whole application; a separate scheduler role that may read only `tenants (id, slug)` is cleaner but changes the role policy of ADR-018 and needs a new ADR (a founder stop). Section 8.1 of DEPLOYMENT_AND_OPERATIONS is the guide; nothing is installed. **Founder decision 2026-12-18: the recommended option**, a dedicated locked-down host with the admin connection string from the secret store. §8.1 has the host checklist. Installing it is part of the deployment (A4 and later), which needs its own go-ahead. |
| D3 | ~~**ONE-06, the restore drill**: needs a populated copy of a database~~ | **Done locally 2026-12-18** (founder decision of that day: on the development machine, with made-up data): ✅ with limits in TEST_STRATEGY. Still open: the same run on staging with a realistic data set, once A4 exists. |
| D4 | ~~**ONE-13 and ONE-18** depend on **O-08**~~ | **Done 2026-12-18:** O-08 decided (option A, 2026-12-17) and built; ONE-13 and ONE-18 are ✅ with limits (PR #103). |
| D5 | **Hold decisions not built**: "keep the late waybill" and a list screen of open holds and results awaiting reconciliation | **Keep the late waybill: plan decided 2026-12-21** ("Làm theo đề xuất đi"). Option B of `docs/phase-11/LATE_WAYBILL_OPTIONS.md`: an adoption record and an adoption-origin shipment; **no carrier row is created or changed**, which replaces the earlier note that it needs one. Q1–Q12 were answered as recommended (§8a). The ADR-016 amendment text K-1 … K-8 was approved the same day ("Duyệt K-1…K-8") and is in ADR-016 §3.6. **Phase 11 accepted 2026-12-21** ("Nghiệm thu theo đề xuất", checklist item 5), so the build of K-1 … K-8 (LWK-01 … 19, migration 0055) started. It is built: PR #123 (parts a and b, migration 0055) and PR #124 (part c, K-7) are merged, and LWK-01 … 19 are ✅. **The list screens were built by PR #117** (`/app/order-holds`, `/app/carrier-reconciliation`), so that part of D5 is done. |
| D6 | **QUE-05** needs three consecutive green GitHub runs of the queue suite | The founder opens and merges the PRs; Docker is not used locally. |
| D7 | **Merge order** of the pushed branches (the founder merges): W1 `phase-11/web-orders-view`, W2 `phase-11/web-roles-ui`, W3 `phase-11/web-hold-resolution`, W4 `phase-11/web-carrier-outcome`, W5 `phase-11/web-file-b`, W6 `phase-11/web-report-late`, then `docs/handoff-web-w1-w6`, `phase-11/gate-one22-e-rules`, `phase-11/hold-evidence-read`, `docs/lookups-due-schedule`, then this list's branch | Each branch is stacked on the one before. `orders/[id]/*` and `batches/[id]/page.tsx` files were staged by the founder by hand (the guard hook blocks `[id]` paths). |

## E. Not decisions, but things nobody has done
- No scheduler, alerting, feature flags or tenant-provisioning CLI exists (DEPLOYMENT_AND_OPERATIONS §10 "Wiring").
- Export files live in PostgreSQL (no object store); notifications are in-app only.
- No third-party integration has been exercised against a sandbox.
- Local-only files (`.env`, `.local/`, seed credentials) are not in git and are not backed up (backup of 2026-11-30 excludes them).
