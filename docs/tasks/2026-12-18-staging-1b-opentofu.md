# Task Record: staging steps 1b and 1c, OpenTofu stack and runbook (nothing applied)

## Plan
This follows step 1a (`2026-12-18-staging-1a-images.md`, PR #111). Founder decisions of 2026-12-18:
- AWS Singapore, with CloudFront's default address for HTTPS.
- While this was being written, it turned out that ADR-018 requires a real PostgreSQL superuser to provision `lsc_app`
  and to migrate (`packages/db/src/provision.ts`, NOT_SUPERUSER; ADR-018 "Hosting"), and RDS has none. Asked, the
  founder chose **PostgreSQL 16 self-run on EC2** ("PostgreSQL tự chạy trên EC2 (khuyên dùng)") over RDS with an ADR
  change.

Nothing is applied. The AWS account, the apply, the image push, the secret values and the migrations of this
persistent database are the founder's steps (`docs/STAGING_RUNBOOK.md`).

## What changed
- `infra/staging/*.tf` (OpenTofu, AWS provider `~> 6.75`, random `~> 3.9`):
  - **Network:** a VPC in two AZs. Public subnets hold the tasks and hosts, with a public IP for egress only and no NAT. Private subnets hold the internal ALB and Redis. An S3 gateway endpoint carries the backup traffic.
  - **Security groups:** least-ingress rules. Only CloudFront reaches the ALB; only the web tasks reach the API; the database and Redis accept the API and backend groups only.
  - **PostgreSQL 16 on an EC2 host** (`data.tf`):
    - data checksums, TLS with a self-signed certificate, and a VPC-only `hostssl` scram rule;
    - WAL archived to S3, plus a nightly base backup, both kept 14 days;
    - the superuser password is made on the host and put in Secrets Manager. It never appears in the state, the user data or a process argument.
    - termination protection is on, and the AMI and user data changes are ignored, so the host is never replaced by accident.
  - **ElastiCache Redis 7:** TLS and encryption at rest.
  - **ECR:** immutable tags, scan on push.
  - **Secrets Manager:** `app` and `admin`, created empty. The runbook puts their values.
  - **ECS Fargate (x86_64):**
    - services `api`, `worker` and `web`, plus a task definition `oneoff` for migrations and other admin commands;
    - read-only root file system with `/tmp` and the Next.js cache as volumes;
    - Service Connect for web→API (`http://api.lsc:3000/api/v1`); the API is not public.
  - **Edge:** an internal ALB behind a CloudFront VPC origin, with an origin-marker header that the ALB checks, and the default `*.cloudfront.net` certificate.
  - **D2 jobs host:** optional and off by default. A systemd timer every 30 s runs `carrier-lookups` from the API image. The environment file sits on a tmpfs and is removed after each run.
  - **IAM:** separate execution roles, so the services cannot read the admin secret. The task role has no permissions.
- `Dockerfile`: `/tmp` and the Next.js cache are created owned by `nonroot` and declared `VOLUME`, so they are writable on ECS.
- `.github/workflows/ci.yml`, job `images`, three new steps:
  - a check that the API image holds no web, test or build packages;
  - `tofu fmt -check`, `init -backend=false` and `validate`, with setup-opentofu pinned by SHA, OpenTofu 1.13.12 and no credentials.
- `.gitignore`: state, tfvars, plans and crash logs.
- `docs/STAGING_RUNBOOK.md` (new): the founder's steps, in order:
  1. account and budget;
  2. tools in CloudShell;
  3. the apply with zero tasks;
  4. images;
  5. secret values;
  6. one-off tasks (provision-role, migrate behind an explicit G-SCHEMA go-ahead, admin units);
  7. starting the services, then the jobs host;
  8. pausing and removing.
  
  It also has a point-in-time restore procedure (untested) and a list of what is not covered.
- `STAGING_OPTIONS.md` and `FOUNDER_DECISIONS_NON_CODE.md` A4 record the EC2 database decision.

## Checks
- `tofu` cannot run on this PC: Windows Application Control blocked it. `tofu fmt -check` and `validate` run on CI (this PR).
- `ci-hygiene.test.ts`: 12 passed after the workflow change.
- PR #111 (step 1a) CI run #518: all five jobs green. The `images` job passed in 53 s. Image sizes were api 372 MB and web 260 MB; the new package check tells whether the API image holds stray packages.

## Reviews
Sonnet: "Ready after fixes". What was fixed:
- **HIGH:**
  - `pg_hba.conf` lacked `local replication`, so the base backup would have failed. Fixed.
  - The jobs-host env file was never removed, because `exec` skipped the trap. Fixed.
  - CloudFront→ALB went over the internet in plain HTTP. It now uses a VPC origin and an internal ALB; it is still HTTP inside AWS, and this is a stated limit.
- **MEDIUM:**
  - The volumes were not writable by `nonroot`. Fixed through the Dockerfile.
  - Variables were not persisted between applies. They now live in `staging.auto.tfvars`.
  - Plan files were not ignored. Fixed.
  - The migrate step lacked the G-SCHEMA gate. Added.
  - CloudShell's disk limit: `TF_DATA_DIR` now points to `/tmp`.
  - The clone must happen after merge. Stated.
  - The restore procedure had too few commands. Now concrete.
- **LOW:**
  - The password could appear in process arguments. Fixed.
  - The database host had more IAM permissions than needed. Trimmed.
  - S3 delete markers and multipart uploads were left behind. Fixed.
  - The web service had no health-check grace period. Fixed.
  - The `oneoff` helper did not check that a task started. Fixed.
  - The lock file is not committed. A note was added.

Not changed: the CloudFront prefix list against the security-group rule quota (noted).

## Limits
- No apply, plan or validate has run on this machine. CI is the first check, and a real apply may still hit
  provider or quota details.
- Staging-only shortcuts, listed in the runbook:
  - `sslmode=no-verify` to a self-signed certificate;
  - HTTP between CloudFront and the internal ALB;
  - tasks and hosts in public subnets for egress;
  - manual patching of the database host;
  - the restore procedure is untested.
- `docs/AI_AGENT_BLUEPRINT.md` still says "four jobs". It is left for the founder.
