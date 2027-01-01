# Staging environment: options for the founder (A4)

**Staging runs since 2027-01-01** (option A, [STAGING_RUNBOOK](STAGING_RUNBOOK.md)). The rest of this page is the choice as it was put to the founder in December 2026.

Prepared on 2026-12-18 for FOUNDER_DECISIONS_NON_CODE A4. **Founder decision of the same day: option A (AWS), HTTPS through CloudFront's default address. Region: Sydney (ap-southeast-2)**, the region the AWS project was assigned to. Singapore needed "advanced features", which remove the hard spending limit (decided later the same day, see the runbook). Nothing has been bought or created. **Second decision of the same day: PostgreSQL 16 on its own EC2 instance instead of RDS.** ADR-018 requires a real superuser to provision `lsc_app` and to migrate, and RDS has none; backups are WAL archiving and nightly base backups to S3 (`infra/staging/data.tf`, `docs/STAGING_RUNBOOK.md`). Creating any cloud account, spending money and deploying are founder steps (CLAUDE.md). The prices are rough, from public pages as of December 2026. Check them in the provider's own calculator or ask for a quote before deciding.

## What staging is for here
Steps, in the order the founder decided on 2026-12-18:
1. Staging exists. *(Done 2027-01-01.)*
2. *(Done 2027-01-01 on the PostgreSQL host, with the limits in ONE-06 of `TEST_STRATEGY.md`.)* The ONE-06 drill runs there with a realistic but made-up data set: `pg_dump`/`pg_restore` on the managed database, then the migrations, the preflights and the regression.
3. The R-13 switch decision (D1).
4. The `carrier.lookups_due` host (D2).

Staging also unblocks the first carrier sandbox test (B2).

**Data:** made up or anonymised only (DEPLOYMENT_AND_OPERATIONS §1).

**Legal:** with no real personal data on staging, the localisation and cross-border questions (A1, A2) do not block it. Production hosting still waits for counsel.

## What it needs (from DEPLOYMENT_AND_OPERATIONS §2 and §10, scaled down)
- PostgreSQL 16 with automatic backups. Point-in-time recovery is wanted, because production will need it and the drill should use the same tools.
- Redis.
- Object storage.
- A secret store.
- A small compute host or two for the API, the worker and the web app.
- The D2 job host (it can be the same small machine on staging).
- HTTPS on a sub-domain.

## Options
| | A. AWS Singapore, managed services | B. Vietnamese cloud (Viettel IDC, VNG Cloud/GreenNode, FPT, CMC) | C. One rented VM running `docker-compose.yml` |
|---|---|---|---|
| Matches production? | Yes, if production also goes to AWS Singapore | Yes, if counsel requires hosting in Vietnam | No: no managed database or PITR. It shows the drill and the app, not the production platform |
| Managed PostgreSQL and PITR | RDS for PostgreSQL, with PITR | Viettel lists managed PostgreSQL and Redis. VNG vDB has daily and on-demand backups; PITR is not confirmed in its public docs. FPT is unclear. Each needs a sales check | No; `pg_dump` from cron |
| Start | Self-service sign-up, card payment, same day | Usually a sales contact and a contract; Vietnamese invoicing | Self-service, same day |
| Rough monthly cost | about USD 80–150: small RDS, small Redis, one or two small compute instances, a load balancer, a few GB of storage | quote needed; often comparable or lower | about USD 20–40 |
| Infrastructure as code | OpenTofu with the AWS provider, the most widely used | provider support varies; part may stay manual | a compose file and a setup script |
| Risk | if counsel later requires Vietnam for production, staging moves too (the IaC is rewritten, the app is not) | slower start; features to confirm one by one | does not test the managed platform, so step 2 has to run again later |

## Recommendation
- **If counsel's answer on hosting is weeks away:** option A. Staging holds no real data, the start is fast, and RDS has PITR and the standard dump tools. The application stays portable (§2), so a move later costs infrastructure work only.
- **If the founder already expects production in Vietnam:** option B, starting with a quote from Viettel IDC (managed PostgreSQL and Redis are documented) and one other provider.
- Option C only as a cheap stopgap. It does not close step 2 in the sense the founder set: "on staging with a realistic data set".

## What the agent can do once the founder decides
- Write the OpenTofu modules (or the compose and setup script for C) and a runbook. Nothing is applied.
- Write the synthetic data generator for step 2. The ONE-06 test already holds the logic.
- The founder (or a person the founder names) creates the account, enters payment details, and runs the apply.
