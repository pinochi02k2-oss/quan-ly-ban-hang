# Task Record: the base images move to Debian 13

## Why
The `images` job on CI accepts one CRITICAL finding, CVE-2026-31789 in the `libssl3` of the Debian 12 base image, until 2027-01-21 (`.trivyignore`). From that day on the job would fail. The plan was to move to a rebuilt Debian 12 image, or to decide on Debian 13 (`HANDOFF.md`, PR #120).

Looked up on 2027-01-01:
- The tag `gcr.io/distroless/nodejs24-debian12:nonroot` still points to the pinned digest of 2026-12-18.
- The [README of the distroless project](https://github.com/GoogleContainerTools/distroless) lists only Debian 13 images. It calls every other tag deprecated and no longer updated.

So a fix will never come to the image that LSC uses. This is decided by the coordinating session (technical delegation of 2026-12-21).

## What changed
- `Dockerfile`: `NODE_IMAGE` is `node:24-trixie-slim` and `RUNTIME_IMAGE` is `gcr.io/distroless/nodejs24-debian13:nonroot`, both pinned by the digest of 2027-01-01. Before, both were on Debian 12.
- `.trivyignore`: the exception is gone, and the file has no entry. The gate has no exception now.
- `DEPLOYMENT_AND_OPERATIONS.md` §3 and `HANDOFF.md` say so.

No code of LSC, no migration, no change to CI.

## Tests actually executed
On the development machine: `ci-hygiene.test.ts` 14 passed (among them CIH-12 to CIH-14), `docs.test.ts` 4 passed. Nothing else, because no code changed.

The images themselves are built, started and scanned only on CI (job `images`): Docker is not used on the development machine.

## Limits
- Nothing is deployed yet, so no running system changes. The staging stack takes the images that are built at that time.
- A newer digest does not come by itself. Whoever prepares a release looks the two tags up again.
