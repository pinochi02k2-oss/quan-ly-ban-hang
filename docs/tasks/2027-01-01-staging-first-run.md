# Task Record — Staging runs on AWS: the first run, the login fix, the restore drill

Date: 2027-01-01. Branch: `infra/staging-first-run`, from `main` at `e237bdb`. Infrastructure code, one fix in the web, documents. No migration, no change of the API.

## Approval
- **2026-12-20, standing permission** ("tự động hóa hoàn toàn"): once AWS has verified the account, the agent builds staging from end to end: plan and apply, build and push the images, make the secrets, run `provision-role`, `migrate` and `load-admin-units` on the staging database, start the services, run the ONE-06 drill. One account, region Sydney, at most 150 USD a month.
- **2027-01-01:** AWS finished its review of the account about 12 noon UTC. The founder was told that the tools open now, and answered **"dựng luôn cho anh nhé"**.
- For the staging database this is the go-ahead that the agent permission policy asks for (deployment, schema and data of a persistent database). `PROJECT_STATUS.md` records it.
- **Not covered, and not done:** production, the R-13 switch, a schedule, a real carrier, payment or social account, the first shop.

## What exists now
- The stack of `infra/staging`, 83 resources: network, CloudFront with an internal load balancer, web, API and worker with one task each, PostgreSQL 16.16 on its own machine with a backup of its log in S3 and a base backup each night, Redis, the secrets, the logs, and CodeBuild.
- The image `2d1b54e0e8f0`, built from the commit `2d1b54e` of this branch. It was built before CI had run on that commit: there was no pull request yet, and the login had to be repaired and tried. From now on an image comes from a commit with green checks (runbook §3).
- The database: role `lsc_app`, migrations `0001` to `0069`, the address data (34 provinces, 3,321 wards), the label `staging`, and the ten made-up shops of the drill. No real person is in it. Nobody can log in yet: the passwords of the made-up users of the drill were kept nowhere.
- Secrets: made at random on AWS and stored there. Only their names and lengths were ever shown.
- Running cost: about 105 USD a month by the price list. The first bill is not there yet.

The address, the account number and the ids are not in the repository, because it is public.

## What changed in the repository
1. **The images are built inside AWS** (`images_build.tf`). CloudShell, where the runbook wanted it, has too little room for it.
2. **The database host is created after its network and its rights** (`data.tf`), because its first boot needs both. In the first run they were created beforehand in an apply of their own, so the new order has not been tried from nothing.
3. **Nobody could log in, and now they can** (`same-origin.ts`, SR-08). The web compared the `Origin` of a request with the address that it knows for itself. Behind a load balancer that is the address of its container, so every login, and every other change, was refused with `FORBIDDEN_ORIGIN`. Now it compares `Origin` with the `Host` header.
4. **Redis never throws anything away** (`maxmemory-policy = noeviction`), because jobs are stored in it. With the default of AWS the worker warned about that at every start.
5. `STAGING_RUNBOOK.md` as the steps really went, with two small helpers; `DEPLOYMENT_AND_OPERATIONS.md`, `STAGING_OPTIONS.md`, `FOUNDER_DECISIONS_NON_CODE.md` (A4, D1, D3), `TEST_STRATEGY.md` (SR-08, ONE-06), `SECURITY_AND_PRIVACY.md` §3.1, `SECURITY_REVIEW.md`.

## The restore drill (ONE-06, runbook §8)
**Passed, with one remark.**
```text
ONE-06 staging drill, 2027-01-01 13:45-14:04 UTC, image tag 2d1b54e0e8f0
generate: tenants 10, orders/tenant 20000, ms 248323, exit 0
summary source: digest a9105422a8a83596592da7441ccdfda8da58cb58963502a716b2bfd30c397726, ms 2313
pg_dump: seconds 15, dump size 163071743 bytes; pg_restore: seconds 30, rc 0; analyze: seconds 2; copy size 634 MB (source 708 MB)
migrate-status (copy): exit 0, pending 0, held none, role compliant, system identifier as the source, database oid 19951
preflight-0041 (copy): exit 0, P1/P2/P3 0/0/0; preflight-o08 (copy): exit 0, O1 0
summary copy: digest a9105422a8a83596592da7441ccdfda8da58cb58963502a716b2bfd30c397726 (same as source: yes), ms 2308
regression (copy), as the images run: FAIL, checks 36, failed 10 (R3-already-done of each tenant)
regression (second copy from the same dump, NODE_ENV=development for this task): PASS, checks 36, failed 0
list timing (copy): tenant scale 200/20000/2000; /order-holds 3.0 ms cold, 1.1 ms warm; /carrier-results/awaiting-reconciliation 405 ms cold, 59 ms warm; seq scan + sort: only of small tables (at most a few rows), sorts in memory
anything unexpected: R3, see below
```
- **R3.** An item that a simulated account has sent already is submitted again, and should answer with its old waybill. The images run with `NODE_ENV=production`, and then no simulated carrier is bound. `SubmitApprovedItem` looks for the carrier before it looks at the old result, so it refused with `CARRIER_ADAPTER_UNAVAILABLE` and wrote that into the audit log. This is the rule that production offers no simulator; the runbook had named the case beforehand. The refusals changed the copy, so it was thrown away, restored again from the same dump, and checked with the other setting for that one task. Nothing in the code was loosened.
- **What it shows:** a dump of 200,300 orders goes into a new database on the same server and behaves there like the original: same content, row-level security, data keys, audit chains, constraints, triggers.
- **What it does not show:** migrations on old data (they ran on an empty database), a restore on another server, the restore to a point in time.
- **The two work lists** need no index of their own at 20,000 parcels for each shop.
- Afterwards the copy and the dump were deleted. The ten made-up shops stay in the database; they cannot be removed, and a second run is refused.

## Tests actually executed
- **Web:** unit tests 214 passed in 23 files; typecheck and lint without a finding. `same-origin.test.ts` was written first: while the routes still used the old comparison, the case of staging failed. The other 15 passed; 14 of them test only the new function.
- **Infrastructure:** `tofu fmt -check`; every plan was read before its apply, none destroyed anything except the old task definitions. At the end a plan finds no difference between the configuration and AWS.
- **On staging:** the login page answers 200. An empty login from the site itself comes back from the API as `400 VALIDATION_FAILED`, one from another site as `403 FORBIDDEN_ORIGIN`. The health check of the API, which reads from the database, answers 200. The worker writes its health line every minute and no longer warns about Redis. The three services are in state COMPLETED.
- **The two helpers of the runbook,** as they stand there: written to CloudShell (same checksum), loaded from another folder, `oneoff` set the label again (exit code 0), `onhost` ran a harmless script.
- **Not run:** a login with a user (nobody knows a password yet), the API tests on this machine (no API code changed), the E2E, load and chaos jobs on staging. CI runs with the pull request.

## Review
One read-only review by a second agent (Sonnet): the login fix as a security change, the infrastructure files, what a public repository may not hold, and the documents against each other and against the code. It ran nothing. The corrected text was not reviewed again.
- **In order:** it found no way for a page of another site to get a request accepted, and no address, id or secret in the changes.
- **Worked in:**
  - `PROJECT_STATUS.md` has the go-ahead now. Two documents already said so.
  - A sentence of the founder's decision of 2026-12-18 had been removed from `FOUNDER_DECISIONS_NON_CODE.md` (who carries out an `apply`). It is back, with a note about the permission of 2026-12-20.
  - The runbook says which commits may be built. Before, "any commit that is on GitHub" would have included a stranger's pull request.
  - The two helpers go to their folder by themselves, and they stop when AWS does not answer. Before, `oneoff` would have waited for ever after the session had expired.
  - The limit for `refresh` is not part of the gap in the login limit, because the web never calls that route.
  - The rest was wording.

## Found on the way, not changed
1. **The login limit counts everybody as one.** The API allows 50 logins in 15 minutes for each client address, but the web calls it from its own address and passes none on. So a stranger can use the 50 up for all shops. It has to be settled before the first real shop (`SECURITY_AND_PRIVACY.md` §3.1).
2. **Staging has no simulated carrier,** see R3. The table in `DEPLOYMENT_AND_OPERATIONS.md` §1 plans provider sandboxes for staging, and there is none yet. So LSC can send no parcel on staging. Whether staging may use the simulators is a question for the founder.
3. **The jobs host (D2)** would meet 10,000 parcels of the made-up shops whose result is unknown and whose carrier is not bound. Runbook §7 says so.
4. **The scan of the registry** names two findings of the level HIGH in the C library of the base image (CVE-2026-146837, CVE-2026-146838), none CRITICAL. The gate on CI looks at CRITICAL only. They go with a newer base image, as soon as one exists.

## Follow-ups
1. The first shop and its owner (runbook §6.1). The founder names the shop, its owner and their e-mail address, and reads the password themself.
2. The points 1 and 2 above: both are in the proposal for Phase 13.
3. The state file of OpenTofu lies only in CloudShell, which deletes the folder after 120 days without use. An S3 backend would end that.
4. R-13 (D1) and the jobs host (D2): the founder's decisions.
