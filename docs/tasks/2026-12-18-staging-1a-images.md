# Task Record: staging step 1a, container images checked on CI

## Plan
Founder, 2026-12-18:
- "làm theo thứ tự từ 1 tới 4": staging first, then ONE-06 on staging, then R-13, then the D2 host.
- From the options in `docs/STAGING_OPTIONS.md` (written for this task), the founder chose **AWS Singapore**, **CloudFront's default address** for HTTPS (no own domain), and, as tools, OpenTofu locally, the Docker Engine locally, and checks on CI.

Step 1 is split into three parts:
- 1a: images (this record);
- 1b: OpenTofu staging stack;
- 1c: runbook for the founder's steps.

Nothing is applied, pushed or created on AWS.

## What changed
- `Dockerfile`: two targets.
  - `api`: the API, the worker, the CLIs and the migration runner (packages/db through type stripping).
  - `web`: the Next.js standalone server.
  - Build on `node:24-bookworm-slim`, run on `gcr.io/distroless/nodejs24-debian12:nonroot`, both pinned by digest and looked up on 2026-12-18.
  - `npm ci --ignore-scripts`; the runtime omits dev and optional packages, so there are no embedded PostgreSQL binaries.
- `.dockerignore`: no secrets, local state, docs or tests in the build context.
- `apps/web/next.config.ts`: `output: 'standalone'` and `outputFileTracingRoot` only when `LSC_NEXT_STANDALONE=1`; the normal build and `next start` (e2e) are unchanged.
- `.github/workflows/ci.yml`: new job `images` (after `verify`, 20 min).
  - It builds both targets.
  - Smoke checks: the OpenAPI drift check runs inside the API image with read-only docs. The worker, `carrier-lookups` and `migrate.ts` each reach their configuration refusal, so every module loaded. The web server answers `/login` with 200 on a read-only file system.
  - It prints the image sizes.
  - No push, no login, no secret, no database.
- `apps/api/test/ci-hygiene.test.ts`: CIH-02 lists the five jobs, new CIH-12 guards the `images` job, and CIH-11 covers it.
- Docs: `STAGING_OPTIONS.md` (new), `FOUNDER_DECISIONS_NON_CODE.md` A4, `DEPLOYMENT_AND_OPERATIONS.md` §3, `TEST_STRATEGY.md` (CIH note).
- Not edited: `docs/AI_AGENT_BLUEPRINT.md` line 25 still says "four jobs". It is an agent-policy document, so the founder decides whether to edit it.

## Checks
- Local Docker: refused by the project hook (ADR-021 row 37, G-DOCKER). The founder's answer did not open that gate, so no image was built locally. The images are checked on GitHub only.
- Local OpenTofu: the binary (v1.13.12, checksum verified) was blocked by Windows Application Control and was removed again. `tofu validate` will run on CI (step 1b).
- Local standalone build of the web app (`LSC_NEXT_STANDALONE=1`): succeeded, and `server.js` answered `/login` with 200.
- Local `npm run ci`:
  - first run: exit 1, because CIH-01 and CIH-02 caught the new job;
  - after the test and workflow fixes: exit 0 (db 283; API 885 passed, 6 skipped; web 29).
- GitHub CI for the `images` job: see the PR.

## Reviews
Sonnet: "Ready after fixes", no blocker. Fixed:
- MEDIUM: the smoke checks did not load the worker or the CLIs. They now do.
- LOW: `.dockerignore` excluded only the root `.env`. It now excludes nested `.env*`, seed credentials and keys.
- LOW: the web smoke step left the container running when it failed. It now uses a `trap`.
- LOW: the digests' architecture is now stated: multi-platform indexes; CI builds amd64.

Still to check from the CI output: that the API image does not contain the web dependencies (image sizes).

## Limits
- No image scan or SBOM yet.
- Images are not pushed anywhere. The registry (ECR) and the push come with 1b and the founder's apply.
