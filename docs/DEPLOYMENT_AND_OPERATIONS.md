# Deployment and Operations

Version 1.1 · 2026-11-28 (10.8 review) · **No production deployment without explicit founder authorization (directive §19 Phase 10, §20).** The hosting jurisdiction is still **undecided** and pending legal review (SECURITY_AND_PRIVACY §4).

## 1. Environments
| Env | Purpose | Data | Integrations |
|---|---|---|---|
| local | Development | Seeded fake data | Simulators only |
| ci | Automated tests | Ephemeral DB per run | Simulators + recorded contracts |
| staging | Pre-production, UAT, pilot rehearsal | Anonymised or synthetic | Provider **sandboxes**. Until there is one, the simulated carrier, comments, messages and AI (ADR-010 point 3a): `APP_ENV=staging`, and the label of the database `staging` |
| production | Live tenants | Real | Only integrations at `PRODUCTION_VERIFIED`; simulators refused. Set `APP_ENV=production`: then nothing starts on a database that has no label `production`, and without that label the database would take simulated rows |

## 2. Topology (cloud-portable)
```
CDN/WAF ─► web (Next.js, ≥2 instances) ─► api (NestJS, ≥2, autoscale) ─┬─► PostgreSQL (managed, HA, PITR, encrypted)
                                                                       ├─► Redis (managed, persistence on)
                                         worker (≥2, autoscale on queue depth) ┘─► Object storage (versioned, encrypted)
Secrets: secret manager + KMS · Observability: OTel collector → logs/metrics/traces backend · Alerts → on-call
```
- **Hosting options:** Vietnamese cloud (Viettel IDC / VNG / FPT / CMC) or AWS/GCP Singapore. The choice follows legal advice on localisation and cross-border transfer.
- **Infrastructure as code:** OpenTofu. Staging: `infra/staging`. Production: to be written once its hosting is decided.
- **Containers:** distroless Node images, non-root, read-only filesystem, SBOM and image scan in CI.

## 3. CI/CD (GitHub Actions)
1. **PR:** lint → typecheck → tests (unit, property, integration, security) → build images → scan → OpenAPI drift check.
2. **Merge to `main`:** deploy to staging automatically → migrations (expand phase) → smoke tests → E2E.
3. **Production:** manual approval in a GitHub Environment by an authorized person → blue-green/rolling deploy → post-deploy smoke → contract migrations later.
4. **Rollback:** redeploy the previous image. Migrations are backward-compatible (expand/contract), so the database rollback is "do nothing".
5. **Step 2 of 11.D (audit entries written last), into use and back:** stop the old build before the new one starts. Both write correct audit chains, also side by side, but three pairs of actions are only kept apart when both sides run on the same build. If both builds have to run for a moment, nobody approves a payment policy or withdraws a consent meanwhile.
6. **Migration `0063` (step 3 of 11.D: the database counts the content of an order), into use and back:**
   - **Before:** a build with step 0 of 11.D is in use. The database refuses the erasure and the key rotation of an older one.
   - **Into use:** stop the API and the worker, migrate, start the new build. No rolling deployment: the older build compares `version`, the new one `content_version`, and side by side each would replace the versions of the other. The migration took 0.3 s for 10,000 orders and 4.0 s for 200,000. Whatever waits for an approval or is approved stays as it is.
   - **Back to the build before:** the older build works on the new schema, and the migration stays. First let running dispatches end (no version is `SUBMITTING`). Stop the API and the worker, run `npm run exports:recheck` of the older build, and only then start it. The two numbers differ for every order whose `version` went up without its content, for example one made from a comment or confirmed by hand after `0063`. What one build has frozen for such an order the other refuses, so these batches get a new version and have to be approved again. Do the same when the new build comes back.
   - **A version that was sent in part** is not checked by the command. If a failed item of it is tried again, it can end as `STALE_ITEM`: nothing is sent, and the failed attempt is closed where it is certain that the carrier has nothing (ADR-016 O-08). A new version of the batch takes the order (`POST /export-batches/:id/regenerate`).
   - **Without `exports:recheck`** the approved versions behave in the same way, and one that waits can be neither approved nor rejected until staff make a new version. Nothing is ever sent with other content than was approved (CV-09).
7. **Step 4 of 11.D (an approval confirms its orders), into use and back:** no migration; step 3 comes before it or with it.
   - **Into use:** let running dispatches end (no version is `SUBMITTING`). Stop the API and the worker together, run `npm run exports:recheck` of the new build, and start it when the command has ended with exit code 0. It prints one line for each shop; a shop that failed is named there, and the command can be run again. The two builds judge an order without a product in different ways (`NO_ITEMS`), and side by side each would replace the versions of the other.
   - **What the command replaces:** the versions that hold such an order and wait for a decision or have one. One that was approved has to be approved again. It leaves a version alone that is being sent or was sent in part: there such an order is not sent, neither by the old build nor by the new one. Orders that were approved before stay drafts and are sent as before.
   - **Back to the build before:** the same steps, with `exports:recheck` of the older build. Confirmed orders stay confirmed. Approvals stay valid, except in a version that holds an order without a product. The older build puts no line from a review into a confirmed order; the item stays open.
8. **Step 5 of 11.D (confirming an order by hand needs a role), into use and back:** migration `0064`; step 4 comes before it or with it, because without step 4 only a member who has the role could confirm an order, and a shop with one person none at all.
   - **Before: tell the shops.** From the start of the new build nobody can confirm an order by hand, until the shop owner gives somebody the role `order_confirmer` ("Xác nhận đơn bằng tay" on the members page). It can go to a member who may change orders. The owner cannot take it themselves, so a shop with one person never confirms by hand. Operators of the operations centre cannot either; before, `orders.manage` was enough for them. The approval of a version confirms its orders as before, so nothing has to wait for the role.
   - **Into use:** migrate, then start the new build. The migration gives the role to nobody and changes no right of a member. It stops, and changes nothing, if a shop has a role of its own with this code. Both builds can run side by side for a moment: the older one still asks for `orders.manage`.
   - **Back to the build before:** nothing to do. It asks for `orders.manage` again. The migration stays. The older build does not know the role: whoever has it keeps it, without effect, and it cannot be taken away until the new build is back.
9. **Step E1 of 11.E (requests to change an order that a carrier has), into use and back:** migration `0065`.
   - **Into use:** migrate, then start the new build. The migration gives the new role to nobody and changes no right of a member. It stops, and changes nothing, if a shop has a role of its own with the code `order_change_approver`. Then the shop owner gives the role ("Duyệt thay đổi đơn đã gửi" on the members page) to an owner or a manager, who needs two-factor login. Until then requests can be made and taken back, but nobody decides about them, and the owner is told so with each request. Nothing else changes: orders that were sent can still be edited as before (the lock is step E3, point 11).
   - **Both builds side by side for a moment:** keep it short, and let nobody make a request meanwhile. The older one does not look for open requests. The database refuses its sending of such an order, with an error that it cannot explain, and "retry failed" would close the failed row and free the order in the middle of a request.
   - **Back to the build before:** first end every open request: `SELECT tenant_id, id, order_id FROM order_change_requests WHERE status IN ('REQUESTED', 'APPROVED')` must return nothing (reject them or take them back). Changes that were approved stay in their orders. The migration stays, and so does the role, without effect. An erasure by the older build leaves the sealed address and notes of change requests: erase no buyer who has one until the new build is back. A key rotation by the older build leaves these two columns under the old key: run `npm run keys -- reencrypt` again with the new one. The older build does not know the kinds `CHANGE_REQUESTED` and `CHANGE_REQUEST_DECIDED`: whoever has such a notification gets an error instead of their list, until the new build is back. If it has to stay for longer, delete them with the administrator's connection (`DELETE FROM notifications WHERE kind IN (…)`): what they say stands on the request.
10. **Step E2 of 11.E (cancelling an order that a carrier has), into use and back:** migration `0066`.
   - **Tell the shops before.** Such an order can be cancelled by request from now on. Whoever has the role of step E1 decides about these requests as well. While one is open, LSC refuses to record or to verify a refund for its order, until the parcel is cancelled or has come back. An order without money can still be cancelled directly, whatever its parcel does (step E3 ends that, point 11).
   - **Into use:** stop the API and the worker together, migrate, then start the new build. The migration changes no row and no right of a member. Side by side, the older API would let a refund pass in the middle of a cancellation. The older worker does not know the event `order.change_ended` and ends no order. If they did run side by side: replay the dead events (runbook 4) and end the order with `POST /order-change-requests/{id}/finish`.
   - **Back to the build before:** first end every open request, with the query of point 9. An approved cancellation is finished, or its outcome is recorded as `FAILED`. Settle the open exceptions `MOVED_AFTER_CANCELLATION`. Let the worker send what still waits, then stop both and start the older build. The migration stays. Orders that were cancelled stay cancelled.
   - **What the older build does not do:** it lets a refund pass at any time. It no longer asks the carrier about a parcel whose cancellation only a person recorded, so nobody hears it when such a parcel moves after all; look at these on the portal of the carrier: `SELECT tenant_id, waybill, end_unconfirmed_since FROM shipments WHERE status = 'CANCELLED' AND end_unconfirmed_since IS NOT NULL`.
   - **What it cannot read** and answers with an error until the new build is back: the request itself when it is about a cancellation, the data export of a buyer who has one, a parcel with the new exception, the list of all exceptions of its shop, and the notifications of whoever got one of the kind `CHANGE_REQUEST_ENDED` (point 9 says what to do about them).
11. **Step E3 of 11.E (the lock on orders that a carrier has), into use and back:** no migration; step E2 comes before it or with it.
   - **Tell the shops before.** From this release on nobody can change or cancel an order directly any more once a carrier has it, or may have it (`ORDER_APPROVAL_WORKFLOW.md` §8f). It takes a request, and a second person with the role of step E1 (point 9). So the owner gives this role before the release. What else they have to know:
     - A shop with one person cannot change such an order at all, because a request needs two people.
     - Without step E4 (point 12) there are no screens for requests: they are made and decided through the API. So bring both into use together.
     - A comment that comes after the sending adds nothing to the order any more, and neither does a review item. For these goods somebody opens one more order (point 13).
     - An open hold locks its order too, also one that was never sent, until somebody has decided about the hold.
     - A File B that was uploaded to the portal by hand locks nothing until its results are imported (as long as R-13 is off). So import them right after the upload.
   - **Into use:** an ordinary deployment. While both builds run side by side, the older one still accepts what the newer one refuses.
   - **Back to the build before:** nothing to do. It accepts direct changes again. If somebody makes one while a request about the order is open, the request can no longer be approved: turn it down and make a new one.
   - **Orders that were edited after they were sent, before this release,** are not repaired (`docs/phase-12/STEP_11E_PLAN.md` §7). If a shop uses the system by then, make a list of them once and compare them with their parcels.
   - **Before step E2 goes back, this one goes back:** with the lock and without requests to cancel, an order that a carrier has could not be cancelled at all.
12. **Step E4 of 11.E (the screens for these requests), into use and back:** no migration.
   - **Into use:** the API and the worker first, then the web. The pages ask the new route `GET /orders/{id}/change-options`. As long as the API does not have it, the page of an order says that the part about changing and cancelling could not be loaded, and the page of a request says only that the data could not be loaded. So nobody can ask, decide or record anything in the web then; the list of the requests works. The other way round, once the API and the worker are there and the web is not, new messages already lead to a page that the older web does not have. So bring the web right after them.
   - **What people see:** a new entry in the menu ("Yêu cầu đổi/huỷ đơn") and a new part on the page of every order. A message about a request opens the request from now on. Older messages open the order, which lists its requests.
   - **Back to the build before:** the web first, then the API and the worker. Messages that were written meanwhile lead to a page that the older web does not have; the requests themselves are not touched.
13. **Part 2 of 11.F (one more order for goods that come after the sending), into use and back:** migration `0067`.
   - **Into use:** migrate, then start the new build, which cannot work without the new table. The migration changes no row and no right of a member. It comes together with step E3 or after it.
   - **What people see:** nothing by itself. Whoever resolves a waiting comment through the API can say `newOrder` (`ORDER_APPROVAL_WORKFLOW.md` §8h). The screen for it comes with point 14. A program that makes orders with `POST /orders` and a `sourceRef` that begins with `live:` or `review:` gets `400` from now on.
   - **Both builds side by side for a moment:** no harm. The older one knows only the first order of a buyer: it sends a comment of somebody whose first order is at the carrier to a person, also when a second order is open. To a call with `newOrder` it answers as if that word were not there.
   - **Back to the build before:** nothing to do. The later orders stay, and go their way like every order; only the links between them are not shown. The migration stays.
14. **The screen for the comments that wait, and the button for the next version, into use and back:** no migration; part 2 of 11.F comes before it or with it.
   - **The API and the worker first, then the web:** the pages need the new routes `GET /review-queue/{id}`, `GET /waiting-orders` and `POST /livestreams/{id}/next-version`. The older web works with the newer API.
   - **Tell the shops:** whoever may change orders finds the waiting comments in the menu. After the end of a livestream every comment that the platform still sends lands there, a "thank you" too, so there can be many. The shop manager, the order staff and the operators with these tasks can now make the next version of a livestream that has none open. That shares the stock again among its drafts; the page says so before.
   - **What a program that reads `GET /review-queue` notices:** the answer has more fields and comes in pages (`nextCursor`), closed items now have the last decision first, and an accepted proposal of the AI is `RESOLVED` instead of `DISMISSED`. Items that were closed before stay as they are.
   - **Back to the build before:** the web first, then the API and the worker. Nothing else is to be done: what was decided stays, and the older build reads it.
15. **The screen to edit an order that no carrier has, into use and back:** migration `0068`, two indexes on `orders`. Nobody can write an order while they are built, so do it when no livestream runs. How long that takes with many orders was not measured.
   - **The API and the worker first, then the web:** the pages need the new routes `GET /order-worklist`, `POST /orders/{id}/address` and `GET /orders/{id}/goods`, and the new parts of `GET /orders/{id}` and its `change-options`. The older web works with the newer API; its list of orders shows the 50 newest, as before.
   - **Tell the shops:** an order from a livestream has no address until somebody asks the buyer for it. Those orders have a list now (Đơn hàng, "Thiếu địa chỉ"), and each address can be entered there. It is best done during the livestream or right after it, before the approval: every change of an order undoes the approval of its livestream.
   - **What a program that uses the API notices:** `GET /orders` comes in pages (`nextCursor`); a line for a confirmed order is refused when the stock is short (`409 INSUFFICIENT_STOCK`), and no longer waits in it; the quantity that a waiting line has tries the stock again, and can be refused; a text with a zero byte is a `400` and no longer an error 500.
   - **Back to the build before:** the web first, then the API and the worker. The indexes stay.
16. **Steps 11.H.3 and 11.H.4 (schedules through the outbox, a queue for every topic, the connections of the worker), into use and back:** migration `0069`.
   - **Into use:** migrate, then start the new build. The migration adds a table and a function, changes no row and switches nothing on; what a schedule needs is in §8.2. Seven topics get a queue of their own with this build, so do what runbook 11 says before the deploy.
   - **The worker opens up to 14 connections,** no longer 10. Set `WORKER_DATABASE_POOL_MAX` only to change that; with less than 14 the worker refuses to start (§4).
   - **Both builds side by side for a moment:** no harm. The older one still sends every topic to `events`, and every worker of both listens on every queue, so each finishes the jobs of the other. Keep it under ten minutes (runbook 11).
   - **Back to the build before:** turn the schedules off (§8.2) and follow runbook 11 again. The table and the function stay, unused.
17. **Step 13.I (limits that count visitors, simulators on staging), into use and back:** no migration.
   - **Before, on staging:** put `WEB_API_SECRET` into the secret of the application (runbook step 4); without it ECS cannot start the API and the web. Check that the label of the database is `staging` (runbook step 5); otherwise nothing starts.
   - **Into use:** an ordinary deployment. Elsewhere nothing changes as long as the new settings are left out. They are `APP_ENV` (the API, the worker and every command that starts the application) and, for the limits, `WEB_API_SECRET` (the same for the API and the web) with `LSC_TRUSTED_PROXIES` (the web).
   - **Then check the number of proxies** as in runbook step 6. Too large a number is the dangerous side: visitors could choose their address and would have no limit by address.
   - **Both builds side by side for a moment:** no harm. Who comes through an older web or to an older API counts as before, in the one counter of the site.
   - **With `APP_ENV` a process needs the database at its start,** because it reads the label. Without it the API starts and waits for its database, as before.
   - **What is no longer in the log of the API:** `X-Forwarded-For`.
   - **Back to the build before:** nothing to do. The older build does not know the settings. It binds no simulator, so parcels to a simulated account are refused again (`CARRIER_ADAPTER_UNAVAILABLE`).

**Current state:**
- **Step 2 by hand only.** Staging runs on AWS since 2027-01-01 ([STAGING_RUNBOOK](STAGING_RUNBOOK.md)). A merge to `main` changes nothing there: somebody builds the images, migrates and starts them with the runbook.
- **Steps 3 and 4 are not built.** There is no production.
- Step 1 runs on every push to GitHub Actions (`.github/workflows/ci.yml`), in five jobs:
  - **verify:** secret scan, dependency audit, lint, architecture rules, typecheck, OpenAPI drift, API and web unit and integration tests, web build;
  - **e2e:** Playwright against the built API and web;
  - **images** (added 2026-12-18 for staging on AWS, `docs/STAGING_OPTIONS.md`):
    - It builds the two targets of the `Dockerfile`: `api` (API, worker, CLIs and the migration runner) and `web` (the Next.js standalone server). Both are distroless and run as non-root.
    - Smoke checks: the compiled API boots for the OpenAPI drift check. The worker, `carrier-lookups` and the migration runner load every module, then refuse for lack of configuration; `job-schedules` prints its usage. The web server answers `/login`.
    - Image scan and SBOM (added 2026-12-21), with Trivy (`aquasecurity/trivy-action`, pinned by commit SHA, v0.36.0):
      - a CycloneDX SBOM of each image (`lsc-api.cdx.json`, `lsc-web.cdx.json`), uploaded as the artifact `sbom-cyclonedx` (kept 30 days);
      - HIGH OS and library vulnerabilities with a fixed version are reported in the log and never fail the job;
      - the gate: a CRITICAL OS or library vulnerability with a fixed version fails the job (`ignore-unfixed`). An accepted exception goes to `.trivyignore` at the repository root, each with a reason and an expiry date (CIH-14: at most 90 days). None today. The only one so far, CVE-2026-31789 in the libssl3 of the Debian 12 base, went on 2027-01-01, when both base images moved to Debian 13: the distroless project publishes and updates only Debian 13 images now;
      - CIH-13 checks that both images are scanned and gated, and that every Trivy step is pinned to a full commit SHA.
    - No push, no registry login, no secret, no database (CIH-12).
  - **load:** NFR-2/3, failure recovery (FAIL-01/02) and the restore drill (BKP-01);
  - **mutation:** Stryker on the financial calculator (≥ 90 %).
- **CI pushes no image.** The images of staging are built and pushed inside AWS, by a CodeBuild project that somebody starts for one commit (runbook §3). So GitHub has no access to AWS. That build does not look at CI: take a commit whose checks are green.
- Not yet: signing the images, and attaching the SBOM to the pushed image.

## 4. Observability
- **Logs:** pino JSON with `requestId`, `tenantId`, `actorId`, `module`, `useCase`. PII is redacted. Retention 30 days hot, 1 year cold.
- **Metrics:**
  - request rate/latency/errors per route;
  - queue depth, age and DLQ size;
  - comment ingestion lag;
  - export generation time;
  - approval-to-submission time;
  - carrier error rate per carrier;
  - COD mismatch count (must be 0);
  - cross-tenant guard denials.
- **Traces:** OpenTelemetry across HTTP → use case → DB → queue → adapter.
- **Alerts (examples):**
  - DLQ > 0 for 10 min;
  - carrier error rate > 10 %;
  - COD mismatch > 0 (Sev-1);
  - audit chain verify failure, including an anchor mismatch (Sev-1);
  - webhook signature failures spike;
  - backup failure.

### Worker logs (ADR-022 WO-1 and WO-2, 11.H.1 and 11.H.2)
One JSON line for each job attempt that ends. **Never logged:** payload, error message, stack, database detail.

| `event` | Meaning | Fields besides `topic`, `queue`, `jobId`, `eventId`, `tenantId`, `traceId`, `attempt`, `maxAttempts` |
|---|---|---|
| `job.completed` | The handler finished | `durationMs`, `waitMs` |
| `job.retry` | The attempt failed; it runs again | the same, and `errorClass`, `errorCode` |
| `job.dead` | Failed for good (runbook 4) | the same, and `errorClass`, `errorCode` |
| `job.stalled` | The worker running it disappeared or froze | none |
| `relay.error` | The relay could not read the outbox or publish an event | `errorClass`, `errorCode`; for one event only `topic`, `eventId`, `tenantId`, `traceId` with them |
| `worker.error` | A queue connection failed, a dead job or the health report could not be written or read, or a call of the lookup schedule failed | only `queue` (`health` for the report, `schedule` for the schedule), `errorClass`, `errorCode`. `SCHEDULE_STUCK`: a call has not ended for about a minute; if the line comes back, restart the worker. An ordinary stop waits for that call, so it may have to be killed; its events run again |
| `worker.health` | Once a minute from each worker, and once at the end of every `carrier:lookups` run | only the eight counts below |

- `errorCode` is an application code or an SQLSTATE; for a lost connection it is one of `ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, `ENOTFOUND`, `EPIPE`. Anything else is `UNCLASSIFIED`.
- **`traceId` follows one piece of work.** The API's request line shows it beside the request id. The same id is in `outbox_events.trace_id`, in the lines of every job that the request started, and in the audit log. To collect the audit rows: `SELECT seq, action, entity_id FROM audit_logs WHERE tenant_id = '<shop>' AND data->'_trace'->>'id' = '<traceId>' ORDER BY seq`. An event without a trace uses its own event id. Commands and rows written by the database carry none. It is not the trace id of OpenTelemetry.
- `waitMs` runs from publishing to the start of the attempt. It is `null` in inline mode.
- `jobId` is the event id; after a replay it is `<event id>-r<number>`.
- **`worker.health` counts all shops together** and names none. No alert reads it yet. Two workers print two lines with the same counts.
  - `deadEvents`: dead events. `stuckEvents`: `processing` past the lease; a running relay takes such a row within about a second, so it stays above 0 only when no relay runs. `reclaimedEvents`: `processing` and claimed more than once; a normal retry shows for a short time.
  - `oldestWaitingSeconds`: age of the oldest waiting event, 0 when none waits. A replayed event counts from the time it is next due, so one that keeps failing to publish looks young.
  - `lookupsLate`: UNKNOWN carrier rows whose lookup is more than five minutes late or has no time. `unknownOver1h`, `unknownOver25h`: UNKNOWN rows by age. `requestingExpired`: `REQUESTING` rows whose lease ended; no scheduled job takes them.
- Failed jobs that were in Redis before 11.H.1 keep their raw error text until they are removed.
- `NO_ROUTE` in a `relay.error` line: the relay took a topic that this version does not know, which happens only while two versions run side by side. The event goes back to `pending` and gets eight tries over about seven minutes. If it is dead after that, replay it once every worker runs the new version (runbook 4).

### Queues and database connections of the worker (ADR-022 WO-3, 11.H.4)
`apps/api/src/worker-queues.ts` names the queue of every topic and the jobs at once of every queue.

| Queue | Topics | At once |
|---|---|---|
| `events` | all others | 5 |
| `carrier-submit` | `carrier.submit_item` | 2 |
| `reconciliation` | `carrier.lookups_due` | 1 |
| `excel` | `export.version_generated` | 1 |
| `tracking` | `tracking.poll` | 1 |
| `followup` | `followup.tick` | 1 |
| `retention` | `privacy.retention`, `audit.anchor` | 1 |
| `consolidation`, `ai`, `notifications` | none yet | 1 each, not counted |

- The numbers are per worker process, for all shops together. They are starting values, not measurements.
- **The worker refuses to start** (exit code 1, before any job, relay or timer runs) when a handler has no route, a route has no handler or names an unknown queue, or when the 12 jobs and 2 spare connections do not fit `WORKER_DATABASE_POOL_MAX` (default 14, from 1 to 100). The message names the topic or the numbers. The API and the commands always use 10 connections and ignore a pool that is only too small; a value outside the range stops every process that reads the settings of the application (`job-schedules` does not).
- **Connections of the whole server, at most:** `10 × API processes + WORKER_DATABASE_POOL_MAX (14) × workers + 10 × commands running at once`. A rolling deploy doubles the first two for a short time. Keep the sum below PostgreSQL's `max_connections` (100 by default, 3 of them reserved).
- To change a route, or to go back to a version without routes: runbook 11.

## 5. Backup and recovery
- PITR ≥ 14 days; daily snapshots; object storage versioning + 30-day deletion protection. **No backup of any kind is kept longer than 30 days** (founder, 2027-01-01, question 8 of [STEP_11I_DESIGN](phase-12/STEP_11I_DESIGN.md); before, snapshots were planned for 35). A buyer who was erased is told when the last backup that still holds them is gone, and that has to be true.
- Targets: **RPO ≤ 5 min, RTO ≤ 4 h** (pilot).
- **Quarterly restore drill** (BKP-01): restore to an isolated environment → run migrations check → run `audit:verify` for all tenants → sample financial summaries recomputed and compared to the stored ones. The drill is recorded in PROJECT_STATUS.md.
- Redis is rebuildable from the outbox (ADR-008), so it needs no backup beyond persistence.
- **Drill procedure (automated as BKP-01 in CI since 10.4):**
  1. `pg_dump -Fc -f drill.dump <db>` (or the provider's snapshot / PITR target);
  2. `createdb <db>_restored` and `pg_restore --exit-on-error -d <db>_restored drill.dump` on an isolated server, with the same roles (`lsc_app`);
  3. check the migrations, the row counts of every table, `audit_verify_chain` for every tenant, RLS (the app role sees nothing without a tenant);
  4. on another server: clear the transaction numbers of the orders (below);
  5. start the API on the restored copy with the **same encryption keys** and recompute a sample of order summaries. Without the keys the restored PII is unreadable: the keys are backed up separately (KMS, 10.6);
  6. record the times and the result in PROJECT_STATUS.md.
- **After a dump was restored into another server,** or the data came there by logical replication, clear the transaction numbers in the two tables of orders, before the API and the worker start:
  ```sql
  BEGIN;
  SET LOCAL session_replication_role = replica; -- the triggers stay out of it: this is no change of an order
  UPDATE orders SET content_tx = NULL WHERE content_tx IS NOT NULL;
  UPDATE order_items SET content_tx = NULL WHERE content_tx IS NOT NULL;
  COMMIT;
  ```
  `content_tx` names the transaction that changed an order last (`0063`, DB-21). Another server counts its transactions from the beginning. Sooner or later one of them has a number that is stored here, and a change it makes would not be counted. It needs the admin connection. A snapshot, a point-in-time recovery and a copy inside the same server keep the count of the server, so they do not need this step; it does no harm there.
- **Not provable before hosting:** PITR and WAL archiving (RPO ≤ 5 min), cross-region copies, and the real RTO with production data volume.

## 6. Operations procedures
| Procedure | Summary |
|---|---|
| Tenant provisioning | `platform_provision_tenant` (admin connection, audited) creates the tenant, its owner and the default policies. Today only `npm run db:seed` calls it: an operator CLI/API with its own authentication is not built (§10) |
| Managed-operations onboarding | Owner grants an authorization in-app → ops admin creates assignments → verified by OPS checks |
| Credential rotation | Per integration (credential vault); KEK yearly and data keys on demand with `npm run keys` (runbook 8); JWT secret rotation ends all sessions |
| DLQ handling | Inspect → fix the cause → `npm run queue:dead` lists them, `npm run queue:replay` replays one (audited, runbook 4) |
| Carrier outage | Circuit open → submissions pause → shop notified → File B fallback offered |
| Compare the waiting versions again | `npm run exports:recheck -- [--tenant <slug>]` replaces every version that is not sent yet and no longer matches the live data; an approved one has to be approved again. Needed after a release that compares versions in another way than the one before, also after going back, because then no event starts the check ([STEP_11D_PLAN](phase-12/STEP_11D_PLAN.md) §5). Safe at any time and again; it changes no order and no money. It needs the environment of the API and `DATABASE_ADMIN_URL`; built form, from `apps/api`: `node dist/cli/exports-recheck.js`. One JSON line per shop (`tenantId`, `stale`, `regenerated`); a failing shop prints its id, class and code, the others still run, and the exit code is 1. The rest of the failing shop is not compared then: remove the cause and run it again |
| Data-subject request | `POST /customers/{id}/dsr/export` or `/dsr/erase` within the legal deadline (runbook 10) |
| Release | Weekly train; hotfix path with the same gates |

## 7. Failure modes and recovery (tested, Phase 10.3)
| Failure | Behaviour | Test |
|---|---|---|
| Worker or DB connection lost mid-transaction | The transaction rolls back; the outbox redelivers; effects are all-or-nothing and idempotent | FAIL-01 |
| DB restart / failover (idle connections dropped) | The process survives; broken connections are discarded; the next requests succeed | FAIL-02 |
| Redis unreachable | Rate limits fall back to per-instance memory; queued jobs are rebuilt from the outbox when Redis returns | FAIL-03, QUE-05 |
| Relay crash between publish and mark | One job, handled once | QUE-01 |
| Poison event | Dead-lettered after max attempts; audited manual replay | QUE-02 |
| Carrier timeout / 5xx / lost answer | Looked up, never resent; retried within limits; retry-failed resubmits only failed items | SHP-01..04, APR-05/06 |
| Client retries a request | Idempotency-Key replays the first answer | idempotency tests |
| DB connection lost while a request is being stored, or after that and before its answer is kept | The Idempotency-Key stays taken: a repeat gets 409 `IDEMPOTENCY_IN_PROGRESS` until the key expires (24 hours), and nothing is done twice | IDEM-12 |
| Concurrent webhooks on one livestream | Serialized by the livestream lock (taken before the insert) | WHK-02 |
| The owner approves a policy while versions are being approved, orders are being sent or File Bs are being started without a pause, or while one of these takes longer than 3 s. For the payment policies also while several livestreams have a backlog of comments, or while a long file of comments is imported (from about 300 lines on) | After 3 s: `409 POLICY_BUSY`, nothing changed. Make the same call again. Figures: `phase-12/STEP_11D2_PLAN.md` §6 | CNF-29 |
| A policy was approved once and has no active version (only a change by hand in the database can cause it) | Nothing is computed with it: the actions that need it end with an error, `GET /policies` too, and the log names the policy. The default is never used in its place. Repair: propose a version of this policy and let the owner approve it | CNF-28 |

## 8. Scheduled jobs
The handlers exist and are tested. Since 11.H.3 (ADR-022 WO-4) the schedules are built, through the outbox (§8.2). **All of them are off, and no timer is installed.** Switching one on needs the founder's go-ahead for that topic, and is one of the preconditions for production (§10). The BullMQ helper `upsertSchedule` is not used.

| Topic (per shop) | Interval | Use case | Manual equivalent |
|---|---|---|---|
| `tracking.poll` | 30 min | `PollActiveShipments`: at most 200 parcels a run, those first whose last news is the oldest. Parcels that never get any news keep their place in front, so a shop with 200 of them would never hear about the others | `POST /shipments/{id}/refresh` |
| `followup.tick` | 15 min | `RunFollowUps` | `npm run job-schedules -- --topic followup.tick [--tenant <slug>]` (§8.2) |
| `privacy.retention` | daily, 02:00 Vietnam time | `RunRetention` | `npm run job-schedules -- --topic privacy.retention [--tenant <slug>]` (§8.2) |
| `audit.anchor` | hourly | `AnchorAuditHead` | `npm run audit:anchor -- [--tenant <slug>]` |
| `carrier.lookups_due` | 30 s (founder decision 11.B.8b Q3) | `RunDueLookups`: due lookups of UNKNOWN carrier rows, never a send (ADR-016 N-3) | `npm run carrier:lookups -- [--tenant <slug>]` (founder decision 11.B.8b Q4). It compiles first; a cron every 30 s should run the built `dist/cli/carrier-lookups.js` under a non-overlapping lock (for example `flock`). Two runs at once are safe (SKIP LOCKED, the claim token), only wasteful. A REQUESTING row left by a crash is not UNKNOWN: this job does not claim it, and a dispatch or "retry failed" looks it up |

### 8.1 Wiring `carrier.lookups_due` (configuration only; nothing here has been run against a real environment)
Status: the use case (`RunDueLookups`) and the schedule rules are built and tested (11.B.8b); the per-shop loop of the CLI `carrier-lookups.ts` is tested (WRK-24, 11.H.1), its start-up only by the CI smoke test. **No scheduler is installed anywhere.** Until one is, or the worker's own schedule is switched on (§8.2; off by default), an UNKNOWN carrier row is looked up only when someone runs the CLI by hand, or when the `carrier.submit_item` event of the same item is redelivered or replayed (it looks up first). A new dispatch or "Retry failed" does not pick UNKNOWN rows up (ADR-022 §1). So the row can wait without limit, and the 24-hour threshold (NR-2, `LOOKUP_THRESHOLD_MS`) is never reached by itself. This section is for whoever deploys; it does not change code.

**What runs.** `npm run carrier:lookups -- [--tenant <slug>]` (built form, run from `apps/api` after `npm run build -w @lsc/api`: `node --env-file-if-exists=../../.env dist/cli/carrier-lookups.js`; `--env-file-if-exists` ignores a missing file silently, so a wrong working directory shows up only as "Invalid configuration" at start). For each shop it runs `RunDueLookups`: it claims at most 50 due UNKNOWN rows (`LOOKUPS_PER_RUN`), looks each up, never sends. A failure before the per-shop loop (no `DATABASE_ADMIN_URL`, no shop) prints one fixed sentence (any other start error: class and code only) and exits 1; otherwise one JSON line per shop on stdout (`tenantId`, `claimed`, `outcomes`, `versionsSubmitted`); a failing shop is a JSON line with `tenantId`, `errorClass` and `errorCode` on stderr and the exit code is 1, the other shops still run. The last line is `worker.health` (§4), also when a shop failed; if the counts cannot be read it is a `worker.error` line on stderr, and the exit code does not change.

**Interval and overlap.** Every 30 s (`LOOKUP_JOB_INTERVAL_MS`, founder decision 11.B.8b Q3). Each row is claimed with SKIP LOCKED and a 2-minute lease, so two overlapping runs, or a run and a dispatch, never look up the same row at once; a lease lapses by itself if a run dies. Overlap is therefore safe, but run one at a time anyway to avoid piling up processes.

**Needs.** The CLI starts the whole application context, so it needs the **full application environment** of the API (`loadConfig`: `DATABASE_URL` with the app role `lsc_app`, `JWT_SECRET`, `TOTP_ENCRYPTION_KEY`, `PII_ENCRYPTION_KEY`, `PII_HMAC_KEY`, `CREDENTIAL_ENCRYPTION_KEY`, and in production `REDIS_URL` and, with `KMS_PROVIDER=local`, `DATA_KEKS`), plus **`DATABASE_ADMIN_URL`**: the CLI lists the shops with the admin connection, so the scheduler host holds a superuser connection string. **Founder decision 2026-12-18 (FOUNDER_DECISIONS D2): a dedicated, locked-down host with `DATABASE_ADMIN_URL` from the secret store**. The other options were not chosen: a separate scheduler role would need a new ADR, and a `SECURITY DEFINER` shop list would reopen shop enumeration. Do not put any of these values in a crontab line or in a log; cron has a minimal `PATH` and starts in `$HOME`, so its lines need an absolute `node` path, `cd <repo>/apps/api &&` and `--env-file=<secret file>` (or a wrapper script that does so).

**The scheduler host (D2).** A checklist for whoever sets it up; none of it exists yet.
- **Purpose:** only this job, plus the other CLIs that need the admin connection (`job-schedules`, `audit:anchor`, `audit:verify`). It serves no web traffic, and no person logs in for daily work.
- **Network:** outbound to PostgreSQL, Redis, the carrier APIs and the KMS only; no inbound port except administration through the provider's bastion or session manager.
- **Secret:** the environment file (`DATABASE_ADMIN_URL` and the application variables above) is fetched from the secret store at start, owned by the service user, mode 0600, never in the image, the repository, a crontab line or a log. Rotate the admin password when a person with access leaves; the job then needs the new value only.
- **User:** a non-login service user that owns nothing else; the repository checkout is read-only to it.
- **Database:** the admin role should reach this database only, from this host's address (`pg_hba.conf` or the provider's network rules).
- **Audit:** keep the host's logs (unit runs, exit codes) with the other operational logs; the database's own audit trail records what the use case does per shop.

**Examples (choose one; adapt paths).**
- systemd (a 30-second period is not possible with cron): a `lsc-carrier-lookups.service` (`Type=oneshot`, `WorkingDirectory=<repo>/apps/api`, `EnvironmentFile=<secret file, mode 0600>`, `ExecStart=/usr/bin/node dist/cli/carrier-lookups.js`) and a `lsc-carrier-lookups.timer` (`OnBootSec=1min`, `OnUnitActiveSec=30s`, `AccuracySec=1s`). systemd does not start a oneshot service again while it is still running, which gives the non-overlap.
- cron with a lock: two lines, one of them delayed by 30 s: `* * * * * cd <repo>/apps/api && flock -n /run/lsc-lookups.lock /usr/bin/node --env-file=<secret file> dist/cli/carrier-lookups.js` and the same line with `sleep 30;` in front.
- Windows Task Scheduler: one task, repeat every 1 minute (its minimum) with "do not start a new instance"; the finest period is then 60 s, which is slower than the decision (the schedule slots start at 30 s, so the first lookups are late by up to a minute). Prefer Linux for production.

**Signals to watch (no alert exists yet; each is a task for the monitoring work).**
- The unit failed or exit code 1 (a shop errored); the `errorCode` lines on stderr.
- No run for more than 2 minutes (the timer stopped).
- `outcomes.ERROR` greater than 0 repeatedly: a row whose lookup keeps failing; it is deferred one hour (`LOOKUP_DEFER_MS`) and the rows behind it continue.
- Rows in `UNKNOWN_NEEDS_RECONCILIATION` older than 24 hours, or any `MANUAL_RECONCILIATION` row: a person must resolve them (`ResolveCarrierOutcome`; the batch page lists manual rows).

**Turning it off.** Stop the timer or remove the cron lines. Nothing else changes: rows stay UNKNOWN and no resend happens (Z-6). The R-13 switch (`R13_SWITCHED_ON`) is independent of this job and stays off.

**Before relying on it.** Run `npm run carrier:lookups -- --tenant <slug>` once by hand against a staging shop and read the JSON line; run the timer for a day on staging and check the signals above; only then enable it in production. Staging has the simulated carrier for it (runbook, step 5). Wiring it in production needs the founder's go-ahead (deployment).

### 8.2 Schedules through the outbox (11.H.3; everything is off)
A schedule only inserts an event into `outbox_events`. A worker then runs it like every other event, with the same attempts and log lines. `job_schedules` holds one row per shop and topic (migration 0069).

| Topic | Who inserts the event | How it is switched on | Suggested timer |
|---|---|---|---|
| `carrier.lookups_due` | The worker, every 10 s, for shops with a due lookup | `CARRIER_LOOKUP_SCHEDULE=on` in the worker's environment. Default `off`; any other value refuses the start | none |
| `tracking.poll` | `job-schedules` on the D2 host | its own timer | at :05 and :35 |
| `followup.tick` | the same | its own timer | at :03, :18, :33 and :48 |
| `audit.anchor` | the same | its own timer | at :10. Useless in production until a real write-once store exists: there the store is `disabled` by default |
| `privacy.retention` | the same | its own timer | 02:15 Vietnam time, without a catch-up at boot, which could run at midday |

**The D2 timer of §8.1 stays the primary path for lookups.** The worker's schedule is a second one. If the timer has just taken the rows, no event is inserted; if the event came first, the timer finds nothing.

**Rules for all five topics**
- At most one event per shop, topic and interval. Two runs at once are safe.
- While the last event is still open (`pending` or `processing`), no new one is inserted, for at most five intervals (lookups: ten minutes). `done` and `dead` do not block.
- After a downtime of the part that inserts, each topic runs once.
- **During a long outage of the workers or of Redis, stop the timers.** Otherwise one more event per shop is inserted after each time limit, and all of them run afterwards: about 10 a day for tracking, 19 for follow-ups, 5 for anchoring.

**The command:** `npm run job-schedules -- --topic <topic> [--tenant <slug>]`, built form `dist/cli/job-schedules.js`.
- One topic per run, always named. `carrier.lookups_due` is refused.
- It covers every active shop, not a suspended one and not the platform tenant. `--tenant` limits it to one shop.
- It needs `DATABASE_ADMIN_URL` only.
- It prints `{"topic", "shops", "inserted"}` and nothing that names a shop. `inserted: 0` is normal within a slot.
- Exit code: 0 done, 1 refused or failed, 2 wrong usage.
- It does not check the time of day: run by hand at noon, `privacy.retention` starts at noon.
- `followup.tick` can write to buyers, and `privacy.retention` erases text for good.

**Limit until `outbox_events` has a clean-up rule:** do not switch the four topics of the D2 host on for more than **ten shops**. They add 169 rows per shop and day, and nothing deletes them yet.

**Switching on, one topic at a time, each with its own go-ahead:** migrate, deploy, replace every worker; then `carrier.lookups_due` first, with the D2 timer already running, watched for a day. For the other topics, try one shop with `--tenant` first.

**What to watch:** `worker.error` lines with `queue: "schedule"`, `lookupsLate` in `worker.health`, the `job.dead` lines of the topic, and the exit codes on the D2 host. **A D2 timer that has stopped is reported by nothing** except the missing lines in that host's log.

**Switching off**
1. Set `CARRIER_LOOKUP_SCHEDULE` to `off` and restart the workers, or stop the topic's timer.
2. Events already inserted still run. To see them, with the admin connection: `SELECT topic, status, count(*) FROM outbox_events WHERE topic IN ('carrier.lookups_due', 'tracking.poll', 'followup.tick', 'audit.anchor', 'privacy.retention') AND status IN ('pending', 'processing') GROUP BY 1, 2`.
3. To roll back, revert the code. The table and the function stay, unused.

## 9. Incident runbooks
Each runbook names its signal, its first actions and its exit. Every operator action listed here is audited.

1. **Suspected cross-tenant leak (Sev-1):**
   - **Signal:** a tenant report, cross-tenant guard denials, or a failing cross-tenant test.
   - **Actions:** take the affected endpoints out (there are no feature flags yet: deploy with the route disabled, or stop the API) → preserve logs → identify scope via the audit → fix + regression test in the cross-tenant suite.
   - **Notify:** tenants and authorities as the law requires (counsel pack, SECURITY_AND_PRIVACY §4).
   - **Exit:** post-mortem.
2. **COD mismatch with a carrier (Sev-1):**
   - **Signal:** `shipment.exception_opened`, or COD mismatch > 0.
   - **Actions:** halt submissions for that carrier → reconcile the affected shipments (remittance import) → correct with the carrier → root cause.
3. **Audit chain verify failure (Sev-1):**
   - **Signal:** `npm run audit:verify` exits 2. This includes `anchor mismatch` and `anchored event missing` (ADR-015).
   - **Actions:** treat it as tampering → revoke and rotate database superuser credentials → isolate DB access → compare against backups and the anchors → forensic review.
   - **Rule:** never "repair" the chain; the broken chain is the evidence.
4. **Dead-lettered event:**
   - **Signal:** DLQ > 0 for 10 minutes.
   - **Actions:**
     1. list the shop's dead events: `npm run queue:dead -- --tenant <shop id>` (newest first, at most 100, then the count; `UNKNOWN` for an event that died before 11.H.2b; `SHOP_NOT_FOUND` for a wrong id). Or find the `job.dead` line in the worker's log (`eventId`, `errorClass`, `errorCode`). Then read the masked message in `outbox_events.last_error` of that event, and fix the cause. The copy in the `<queue>-dlq` queue holds only class and code (11.H.1);
     2. check the row itself: `SELECT status FROM outbox_events WHERE id = '<event-id>'`. A `job.dead` line can belong to an event that is `done`: the work finished and the job failed only afterwards. Then nothing is replayed, and there is no copy in the DLQ (WRK-30);
     3. if the row is `dead`, replay: `npm run queue:replay -- --tenant <shop id> --event <event-id> --actor <user id> --reason "<why it is safe now>"`. It needs PostgreSQL only; the worker publishes the event within about a second, with its full number of attempts.
   - **Who may be the actor:** an active member of the shop, or an operator with a valid assignment and authorization, who holds the permission of the event's topic (`topic-permissions.ts`) and has two-factor login where the API requires it. `--actor` is a statement by whoever runs the command, not a login: access to this host is the real control.
   - **Refusals:** `EVENT_NOT_FOUND`, `EVENT_NOT_DEAD`, `TOPIC_NOT_REPLAYABLE`, `ACTOR_NOT_AUTHORIZED`, `MFA_ENROLLMENT_REQUIRED`, `FORBIDDEN` (names the permission). Nothing is changed then.
   - **Why replay is safe:** handlers are idempotent, and `carrier.submit_item` looks up before it sends (WRK-19). The replay and its audit record (`queue.dead_letter_replayed`) are one transaction. Do not write personal data in the reason; phones and e-mails are masked, names are not.
   - **First rollout of 11.H.2b:** (a) let replays of the old command finish: no job with `:replay:` in its id may be waiting, delayed or active; (b) migrate, then deploy; (c) replace every worker before the first new replay, because an older relay publishes a replayed event under its old id, which BullMQ ignores.
   - **Rollback of 11.H.2b:** stop replaying; `SELECT id, status FROM outbox_events WHERE replay_count > 0 AND status IN ('pending', 'processing')` must return nothing; then revert the code. The column, index and functions stay.
5. **Redis outage:**
   - **Behaviour:** the API keeps serving, and rate limits fall back to per-instance memory (FAIL-03).
   - **Actions:** restore Redis → restart the workers → the outbox re-dispatches what was pending (QUE-05). No data is lost, because the outbox lives in PostgreSQL.
6. **Database restart or failover:**
   - **Behaviour:** the processes survive and drop broken connections (FAIL-02). In-flight transactions roll back, and the outbox redelivers (FAIL-01).
   - **Actions:** check `audit:verify` and the DLQ afterwards.
7. **Restore from backup:**
   - **Procedure:** follow §5. Restore with the **same keys**: `DATA_KEKS` (or the KMS key), `PII_HMAC_KEY`, `TOTP_ENCRYPTION_KEY`, `CREDENTIAL_ENCRYPTION_KEY`.
   - **A dump restored into another server:** clear the transaction numbers of the orders first (§5).
   - **Then:** run `audit:verify`. Anchors newer than the backup report `anchored event missing`. This is expected after a restore and must be written down in the incident record.
   - **Erased buyers come back.** A database restored to an older point holds everybody who was erased since then, and the record of the erasure is gone as well. Nothing in LSC notices this today, and **a command for it is missing** (`docs/phase-12/STEP_11I_DESIGN.md` §8). Until it exists, by hand:
     1. **Before the restore,** if the old database can still be read, note shop and customer id of every row of `dsr_requests` with `kind = 'ERASE'` and `status = 'COMPLETED'` that is newer than the backup. To read across shops this needs the admin connection to the database. The ids alone name nobody. Keep the list outside the database. If the old database cannot be read, ask every shop which buyers it has erased since the time of the backup.
     2. **After the restore** only the owner or an admin of the shop can erase (`tenant.settings_manage`), and only while the API runs. LSC cannot do it for them, and the API cannot be opened for some people only. So tell each shop on the list, before it goes back to work, to erase these customers again (point 10), and not to send or export anything of them until then.
     3. **Leave the worker stopped** until these shops have erased again: the worker makes new export files, and it sends the automatic messages to buyers once a real channel is connected. An erasure does not need the worker. What waits meanwhile (comments, changes of orders) stays in the outbox and is done afterwards.
     4. **If LSC refuses** (`OPEN_ORDERS`): the restored copy does not know that a parcel has arrived or that an order was cancelled since the backup. Bring the order up to date first: ask the carrier for the parcel again (`POST /shipments/{id}/refresh`; no page has a button for it yet), or cancel the order if it had been cancelled. Then erase again.
     5. Write down in the incident record who was on the list, and when the last one was erased again.
8. **Key compromise or scheduled rotation (ADR-014):**
   - **KEK:** put the new KEK first in `DATA_KEKS`, keeping the old one second → deploy the API and the worker → `npm run keys -- rewrap --tenant <slug>` for every shop → remove the old KEK → deploy.
   - **One shop's data key:** `npm run keys -- rotate --tenant <slug>`, then `npm run keys -- reencrypt --tenant <slug>`. Message bodies and export snapshots stay under their old key (immutable evidence), which remains readable.
   - **JWT secret:** rotate. Every session ends at once, and users log in again.
9. **Leaked integration credential:** revoke it at the provider → `POST /social-accounts/{id}/disconnect` (its vault secrets are revoked) → connect the account again with the new credential → check the audit for its use. No real provider is connected yet.
10. **Data-subject request:**
    - **Export:** `POST /customers/{id}/dsr/export` (`customers.manage`). Before handing the package over, read the comments marked `authorKnownByNameOnly`: they were matched by name only, ignoring accents and capitals, so another person may have written them.
    - **Erase:** `POST /customers/{id}/dsr/erase` (`tenant.settings_manage`). `409 CUSTOMER_BUSY`: somebody is working on this customer's orders, comments or messages right now. Nothing was changed; try again a little later. If it keeps coming back, look for a long import, a retention run or `keys -- reencrypt` in this shop.
    - **When a shop may erase.** LSC refuses it only while an order is open, or a request about one is: a request to change it until somebody has decided (step E1 of 11.E), one to cancel it until it has ended, with its order or without it (step E2). Otherwise a cancelled order never counts as open. It does not look at a parcel whose order was cancelled, at the COD, at money that is held, or at the claim period. The step that does (11.I, `docs/phase-12/STEP_11I_DESIGN.md`) is designed and not built. Until then erase only when all of this is true:
      1. every parcel of this buyer has arrived or come back, or the carrier has cancelled it, **also a parcel whose order was cancelled in LSC**. If only a person recorded the cancellation, wait until the carrier has confirmed it or 14 days have passed. And no sending of these orders is still running, has an unknown result, or waits for a person or for the result file of the portal: the carrier may have made a parcel that LSC does not know yet;
      2. the COD of every parcel is settled, and the shop holds no money of this buyer;
      3. no complaint is open;
      4. 15 days have passed since the last parcel arrived or came back, or longer if the shop gives its buyers a longer time for claims (at most 6 months).
    - **If it is too early,** the whole erasure has to wait, the profile too, because LSC cannot erase a part. That can take longer than the 72 hours. The founder accepted this on 2027-01-01 as the way until the steps I1 and I2 are built (question 9 of the design). They have to be built before the first real buyer: section 10 of this document. Tell the buyer within the 72 hours what will be erased and when, and note the day: LSC reminds nobody.
    - **A parcel without tracking** (sent with File B, or by hand): LSC never learns that it arrived, so it refuses the erasure of this buyer for good (`OPEN_ORDERS`). The step that lets a person record the arrival is designed and not built (I3). If the parcel came back, a request to cancel its order can say so, with a file (step E2 of 11.E), and the order ends. Do not cancel a delivered order to get round this: its goods would go back into the stock, and the figures would be wrong. Tell the buyer that the erasure waits, note the request, and tell the operator of LSC.
    - **What stays readable.** Old export versions and their files keep the buyer's name, phone and address, for everybody with `batches.read`. Say so in the answer to the buyer.
    - Both are recorded in `dsr_requests` and audited. Answer within the legal deadline: 72 hours from the moment when it is clear who is asking (founder's answer of 2026-12-04).
    - Erasure pseudonymises the customer; financial and audit records stay (SECURITY_AND_PRIVACY §5).
11. **Changing a queue route, or going back to a version without routes (ADR-022 WR-4):**
    - **Danger:** job ids are unique only within one queue. An event whose job is still open in the old queue ten minutes after it was published is published again, then into the new queue, and runs twice. Every worker listens on every queue, so younger jobs are simply finished.
    - **Before the deploy:** choose a quiet moment. `stuckEvents` and `reclaimedEvents` in `worker.health` are 0, and with the admin connection `SELECT topic, count(*), min(created_at) FROM outbox_events WHERE status = 'processing' GROUP BY 1` returns no row: a job that waits, runs or stands between two tries normally has such a row. The exception is a job that reached Redis while its reply was lost: its row is `pending` again, so there must also be no new `relay.error` line.
    - **After it:** check the start-up line `Queue routes checked` and the `queue` field of the job lines.
    - **What stays in Redis** under the old queue name (failed jobs and their copies) is not used again. A dead event is replayed as usual (runbook 4) and takes the new route (WRK-34).
    - **Do not go back further than 11.H.1 while routed jobs exist:** older versions take two connections per job, and jobs of several queues could block each other for good.

## 10. Before the first production deployment
This needs explicit founder authorization. **None of this is done**, and all of it is outside the repository.
- **Hosting** (after legal advice):
  - managed PostgreSQL with PITR;
  - Redis;
  - object storage;
  - a secret manager and KMS;
  - a real KMS key provider and a real write-once anchor store (ADR-014, ADR-015).
- **Wiring:**
  - the job schedules of §8;
  - alerts §4 on a real observability backend;
  - a tenant-provisioning CLI or operator API (§6);
  - feature flags to switch off one route (runbook 1).
- **Staging:** run the E2E suite and the load and chaos jobs there. The restore drill ran there on 2027-01-01 (ONE-06).
- **Data checks before a database with real data is used:** `npm run db:preflight-0041` (ADR-016 R-14) and `npm run db:preflight-o08` (ADR-016 C-4: no FAILED_RETRYABLE row written before migration 0048 (when the application began to write the uncertain marker) without one; each counted row is checked with the carrier first). Both read only, as the table owner.
- **Buyer data (11.I):** steps I1 and I2 of [STEP_11I_DESIGN](phase-12/STEP_11I_DESIGN.md) §12 are built before the first real buyer is in LSC, and I3 before the first shop that sends parcels without tracking (File B, or by hand). Founder, 2027-01-01, question 9.
- **Sign-offs:**
  - an external penetration test;
  - legal sign-off (privacy notice, consent wording, retention periods, cross-border transfer). Counsel also gets the seven open points about buyer data in STEP_11I_DESIGN §11. Whether one of them has to be answered before the first real buyer is not decided.
- **Pilot data:**
  - a carrier sandbox certified for the first carrier (8.7);
  - real bank statement samples.

## 11. Local development
- **Setup:** see README.md.
  - Database: `npm run db:local` (Docker-free PostgreSQL) or `docker compose up -d`.
  - Other commands: `npm run db:provision-role`, `db:migrate`, `db:seed`, `dev`, `worker`, `ci`.
  - **Application role (ADR-018 D3, Proposed):** `db:migrate` no longer creates, alters or repairs `lsc_app`; it only checks the role and refuses (`ROLE_POLICY`, exit 3) before it reads the history or plans anything if the role is missing or does not meet the policy: `LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT`, a member of no role and no role a member of it. Roles belong to the whole PostgreSQL cluster, so one provisioning serves every database of it.
    - **Before the first `db:migrate`**, with a **superuser** `DATABASE_ADMIN_URL` and `APP_DB_PASSWORD` set, run `npm run db:provision-role`. It creates the role when it is missing; when the role already meets the policy it changes nothing and needs no password. It connects to the maintenance database `postgres` and takes a lock there, so two provisioning runs do not overlap.
    - **A role that an older `db:migrate` created** is `INHERIT` and is refused until `npm run db:provision-role -- -- --repair-attributes` restates its attributes (the password is not touched; the second `--` is what makes npm pass the option on through the workspace script). Memberships are never removed by the tool: a role with a membership in either direction is refused even with that option, and an operator has to look at it.
    - **Rotation:** set `APP_DB_PASSWORD` and run `npm run db:reset-app-password` (applies no migration; only the password, and only of a role that meets the policy), then update `DATABASE_URL` to match and restart the API and the worker. New connections fail between the reset and the restart; there is no overlap of two passwords.
    - The password is sent to the server as a SCRAM-SHA-256 verifier, not as text, and is built with the `scram_iterations` of the server, which must come from its configuration (not from a setting of one session, role or database) and be at most 100,000, the limit of the `pg` client. A server that logs DDL (`log_statement`) still records the statement with the verifier; that log is outside what this tool controls. `db:migrate:status` prints the state of the role. When the server answers one of its reads with an error that the command can recover from (a missing privilege, say), it says `INSPECTION_FAILED` with the SQLSTATE, prints what it could not read (the history, the files pending, the held files) as `unknown`, adds a `WARNING` line and still exits 0: read the output, not the exit code. An error that is not an error of the server, or a transaction that cannot be recovered, ends the command with its own message.
  - **Migration name resolution:** the runner sets `search_path = public, pg_temp` for its session. A migration file run by hand (for example with `psql`) does not get this.
  - **Before migrating:** `npm run db:migrate:status` prints the host, port, database, user and server version it reaches, and the migrations `db:migrate` would apply. It changes nothing and needs only `DATABASE_ADMIN_URL`. `db:migrate` applies **every** pending file and does not ask: seeing a file listed as pending does not approve it, and the status command does not stop anyone from applying it. It does not check that applied files are unchanged.
- **Path length:** the session folder path is longer than Windows' 260-character limit, so `packages/db/src/embedded.ts` copies the PostgreSQL binaries to a short temp path. Moving the repository to a short path removes this.
- **Tests:** local vitest is blocked by Windows Application Control on this machine, so the tests run in CI.
