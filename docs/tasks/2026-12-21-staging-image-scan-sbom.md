# Task Record: image vulnerability scan and SBOM for the staging images

## Plan
`DEPLOYMENT_AND_OPERATIONS.md` §2 and §3 say that an image scan and an SBOM come with staging. Until now §3 listed them as missing, and so did the Task Record of staging step 1a. The coordinating session assigned this task on 2026-12-21, under the founder's delegation of technical decisions to it.

The scope is the `images` job of `.github/workflows/ci.yml`, for the two images it builds: `lsc-api:ci` and `lsc-web:ci`. Nothing is pushed, there is no registry login, no secret and no database.

## Decisions
- **Scanner: Trivy through `aquasecurity/trivy-action`.**
  - It is pinned to `ed142fd0673e97e23eac54620cfb913e5ce36c25`, which is v0.36.0, published 2026-04-22.
  - The tag is annotated, and its SSH signature is verified by GitHub. The tag object is `a9c7b0f…` and it peels to that commit.
  - The tag was published after the March 2026 supply-chain incident on this action's tags. The pin is by SHA, so a re-pointed tag cannot change what runs.
  - The action installs Trivy v0.70.0 itself through `aquasecurity/setup-trivy`, which is also pinned by SHA inside the action.
- **The gate:**
  - It fails on CRITICAL OS or library vulnerabilities that have a fixed version (`severity: CRITICAL`, `ignore-unfixed: true`, `vuln-type: os,library`, `exit-code: '1'`).
  - HIGH is reported in the log (`exit-code: '0'`). It also uses `ignore-unfixed`, so that it lists only what an update can fix.
  - The web gate runs even when the api gate fails (`if: !cancelled()`), so one run lists both images.
- **SBOM:**
  - A step creates `sbom/` first, because Trivy does not create the folder of its output file.
  - The SBOM steps set no `scanners`. With `format: cyclonedx`, Trivy then writes the package inventory only and scans nothing, so the SBOM holds no vulnerability data.
  - One CycloneDX file per image, made by Trivy (`format: cyclonedx`): `sbom/lsc-api.cdx.json` and `sbom/lsc-web.cdx.json`.
  - They are uploaded as the artifact `sbom-cyclonedx` with the `actions/upload-artifact` pin already in `ci.yml`, and kept 30 days.
  - The SBOMs are made and uploaded before the gates, so they exist even when a gate fails.
- **Each call sets its own inputs.** At this pin the action writes its settings to `trivy_envs.txt`, clears that file at the start of each call and deletes it at the end. Settings therefore do not carry over from one call to the next. This is the fix for the leak in older versions, issue #422 of the action.
- **Exceptions:** an accepted finding goes in `.trivyignore` at the repository root, with a reason and an expiry date. Trivy reads that file by default. See "First CI run" for the one entry.
- **Timeout:**
  - The job keeps 20 minutes, and CIH-12 is unchanged.
  - The vulnerability database is downloaded once and cached by the action. The six Trivy calls are expected to take a few minutes.
  - If the first CI run shows the job close to 20 minutes, the limit is raised in a follow-up, with the measured time given as the reason.
- **Words:** CIH-12 forbids the words `aws` and `ecr` in the job, so no Trivy database mirror on `public.ecr.aws` is named. The action's defaults (`mirror.gcr.io`, then `ghcr.io`) are used.

## What changed
- `.github/workflows/ci.yml`, job `images`, after the OpenTofu checks:
  - one step that creates `sbom/`, two SBOM steps and one upload step;
  - two HIGH report steps and two CRITICAL gate steps.
- `apps/api/test/ci-hygiene.test.ts`: new **CIH-13**. It checks that:
  - every Trivy `uses:` is pinned to a 40-character SHA;
  - each image has exactly one CRITICAL gate, with exit 1, `ignore-unfixed` and `os,library`, and exactly one CycloneDX step;
  - there are exactly two HIGH steps, and both exit 0;
  - no Trivy step has `continue-on-error`, and none combines severities;
  - each SBOM step writes `sbom/lsc-<image>.cdx.json`;
  - `sbom/` is created before Trivy writes to it;
  - the SBOM folder is uploaded within the step that uses the pinned `upload-artifact`.
- `docs/DEPLOYMENT_AND_OPERATIONS.md` §3: the scan and the SBOM are described, and the "Not yet" line now names only the registry push, signing and attaching the SBOM.
- `docs/TEST_STRATEGY.md`: CIH note for 2026-12-21.

## Checks
- `npx vitest run --config vitest.nodb.config.ts test/ci-hygiene.test.ts` (in `apps/api`): **13/13 passed**.
- `npm run lint` (ESLint): exit 0.
- The workflow parsed as YAML.
- **Not run locally:** Docker and Trivy. The project hook refuses local Docker (ADR-021, G-DOCKER). Whether Trivy runs, how long it takes and **which CRITICAL or HIGH findings exist today** is known only from the first CI run on the PR.
  - If the gate fails, the findings are listed in the PR. Each is then either fixed (for example a newer digest for `node:24-bookworm-slim` or the distroless base, or a dependency update) or added to `.trivyignore` with a reason and an expiry date. The gate is not weakened silently.

## First CI run: one CRITICAL, accepted with an expiry
PR #120, CI #545: the gate failed in both images on **CVE-2026-31789** in `libssl3` 3.0.18-1~deb12u2, fixed in 3.0.19-1~deb12u2 (DSA-6201-1). It was the only CRITICAL finding.
- **Where it comes from:** the `libssl3` package of the distroless runtime base, `gcr.io/distroless/nodejs24-debian12:nonroot`. The runtime stages copy only the application and `node_modules` from the `node` build image.
- **Why no newer digest:** on 2026-12-21 the `nonroot` tag still resolved to the pinned digest `sha256:14d42e25…` (registry query). No rebuilt distroless image exists yet, although Debian bookworm already ships 3.0.20 and 3.0.22.
- **Why it is accepted:**
  - the overflow needs a 32-bit platform, and the images run linux/amd64 only;
  - it also needs an X.509 certificate larger than 1 GB;
  - OpenSSL rates it Low (advisory 2026-04-07).
- **Decision:** `.trivyignore` entry `CVE-2026-31789 exp:2027-01-21` (30 days), with its reason above it. When it expires, the gate fails again, and the fix is to move both digests to a rebuilt image.
- **Considered and not done:** switching the runtime to `nodejs24-debian13`. Its OpenSSL is fixed, but that is a change of base distribution, not a digest bump.
- **New guard:** CIH-14. Every entry has a reason that names it, an "Added" date, and an expiry 1–90 days after that date.
- **Local checks:** `ci-hygiene.test.ts` 14/14, ESLint clean. Trivy's reading of the entry is shown only by the next CI run.

## Reviews
Sonnet, read-only, separate context: one likely blocker, otherwise sound. Fixed:
- **Likely blocker:** nothing created `sbom/` before Trivy wrote to it. A `mkdir -p sbom` step now runs first.
- **Medium, in CIH-13:**
  - The HIGH check could pass with zero HIGH steps. It now requires exactly two.
  - `continue-on-error` and combined severities were not refused. They now are.
  - The upload check could match a later step. It is now limited to the upload step.
  - The SBOM file names were not checked. They now are.
- **Low:** the SBOM steps might also run a secret scan. Per Trivy's CycloneDX behaviour, no scanner runs unless one is set; this record says so, and it was not verified locally.
- Not changed:
  - The web gate still runs after a failed build. That only adds noise to a job that has already failed.
  - `vuln-type` may print a deprecation warning in newer Trivy.
  - A database download outage can fail the job. That is an accepted risk.

## Limits
- The images are not signed, and the SBOM is not attached to a pushed image (no registry yet).
- Secret and misconfiguration scanners are not enabled on the images (`scanners: vuln`). The repository's secret scan is Gitleaks in `verify`.
- Unfixed vulnerabilities are not reported.
