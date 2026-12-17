# Task Record — configuration guide for the `carrier.lookups_due` schedule

## Plan
Founder (2026-12-17, "chỉ viết tài liệu cấu hình"): document how to wire the 30-second lookup job; no code, no scheduler installed, nothing run.

## What changed
- `docs/DEPLOYMENT_AND_OPERATIONS.md` §8.1: status (no scheduler exists), what runs, interval and overlap, needs, systemd and cron examples, Windows limit, signals to watch, how to turn it off, steps before relying on it.

## Local CI
Documentation only; no code or test changed. `npm run ci` not run.

## Reviews
Sonnet: "Ready after fixes", no HIGH. Fixed: the full application environment is required, cron lines need `cd`, absolute `node` and an env file, the working directory of the built command, the CLI has no test of its own, the pre-loop exit-1 path. Not verified by the reviewer: whether the dispatch path honours the lookup lease (the text says a run and a dispatch never look a row up at once; the repository comment says so, no test read).

## Limits
Nothing was run on a real host. The `DATABASE_ADMIN_URL` requirement is a decision for the founder (see the section).
