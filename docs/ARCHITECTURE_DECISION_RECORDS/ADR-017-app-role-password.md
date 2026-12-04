# ADR-017 — The migration runner no longer rewrites the application role's password

**Status:** Accepted by the founder on 2026-12-04, **with the supersession below** (proposed 2026-12-01). The acceptance is of the decision that the migration runner does not rewrite the password of `lsc_app` and that a password change is a separate command; the mechanism of points 1, 2 and 4 is replaced by ADR-018 (S4.2B and S4.3), which was accepted the same day. Recorded after the implementation (`366ef1f`). **Update of 2026-12-04 (S10):** the text below describes `366ef1f` and is **partly superseded** by `2b1fc0e` (ADR-018, S4.2B and S4.3, also Proposed): `migrate()` no longer creates, alters or repairs `lsc_app` and takes neither `appPassword` nor `resetAppPassword` (both are gone); the role is made by `db:provision-role` (superuser), and `migrate()` refuses a role that does not meet the policy (`ROLE_POLICY`). `db:reset-app-password` changes only the password of a compliant role. Point 4 and the MIG-08 line below, which name `resetAppPassword`, no longer match the code. The text was not rewritten.

## Context
- The runtime connects as `lsc_app`. The API and the worker read its password from `DATABASE_URL`. The migration runner reads `APP_DB_PASSWORD`.
- Before this change, every `npm run db:migrate` ran `ALTER ROLE lsc_app … PASSWORD`, also when no migration was pending.
- The two settings are separate. If they differed, a migration changed the password under the running processes: open connections kept working and new ones failed to authenticate, so the fault could appear later.
- Roles belong to the PostgreSQL cluster, not to one database.
- Found by a source audit on 2026-12-01 (F2). No incident is known.

## Decision
1. `migrate()` sets the password only when it **creates** `lsc_app`.
2. For an existing role it restates the restrictions on every run (`LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION`) and leaves the password.
3. Changing the password is an explicit act: `npm run db:reset-app-password`. It applies no migration.
4. `migrate()` takes `resetAppPassword` (default `false`). The test global setup passes `true`, because a reused test server keeps the role from an earlier run with another password.

## Alternatives
- **Keep rewriting on every run.** It keeps the password in step with `APP_DB_PASSWORD` without a second command, but any mismatch with `DATABASE_URL` locks the runtime out as a side effect of a schema change.
- **A reset flag on `db:migrate`.** Rejected: a password change would also apply pending migrations, and a flag passed through nested `npm run` calls is easy to lose.
- **Reset only when a login with `APP_DB_PASSWORD` fails.** Rejected: it still rewrites the password silently in the very case where the two settings disagree.
- **Remove role handling from the runner.** Rejected: a fresh database needs the role before the migrations grant to it.

## Consequences
- **Changed behaviour:** editing `APP_DB_PASSWORD` and running `db:migrate` no longer changes the password.
- **No warning:** the runner does not say that an existing role's password differs from `APP_DB_PASSWORD`.
- `APP_DB_PASSWORD` is still required, and still checked for length, even when it is not used.
- **Rotation** is: set `APP_DB_PASSWORD`, run `db:reset-app-password`, set `DATABASE_URL`, restart the API and the worker. New connections fail between the reset and the restart; there is no overlap of two passwords.
- The reset command does not check which server it reaches, or that `DATABASE_URL` matches.
- **Not solved:** when a password is set, it is a literal in the SQL statement and can reach the server log, depending on its settings.
- No deployment exists, so no running environment needs a migration step for this change.

## Verification
- **MIG-04..07:** the statements issued for a missing role, an existing role, a reset and a short password.
- **MIG-08:** on a server of its own, a second `migrate()` with another password leaves the old one working and restores `NOBYPASSRLS`; `resetAppPassword` changes it.
- Local run on PostgreSQL 16.16: MIG-05 and MIG-08 failed before the change and pass after it.
- CI #121: API 487/487. Individual execution of MIG-08 on Linux is not verified; job logs were not opened.
- `db:reset-app-password` has no repository test. Its script was run once against a throwaway server from outside the repository.
