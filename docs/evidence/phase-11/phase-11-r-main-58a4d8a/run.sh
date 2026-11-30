#!/usr/bin/env bash
# Main R run of Phase 11 (PRE-RUN section 1), one run per scenario file. NOT APPROVED until the founder says so.
#
#   run.sh --check   checks the preconditions and prints the header; runs nothing
#   run.sh --run     runs k1a, k4, k5, k6 once each, one log per file
#
# A log that already exists stops the script: no run is repeated without the founder's approval.
set -u
REPO=/c/Projects/LiveCommerce
D=$REPO/.local/reports/phase-11-r-main-58a4d8a
COMMIT=58a4d8a5dfefad825fa6616c0d6eab01390dccb6
BIN=$REPO/.local/pg16/unpacked/package/native/bin
TGZ=$REPO/.local/pg16/windows-x64-16.16.0-beta.19.tgz
TGZ_SHA=77dd8768251d210428309a57c5619be138fbb9c8b59f8ba2358e9e13394fd94a
POSTGRES_SHA=b2c24e922b8f9598ddae1ca1a056c5143a8c62087d94ab3dd76dc06f811e621f
INITDB_SHA=203a06fa85207b7c9f8d2560c93b93ca03f2b958f62b5d642a407532281d6ed5
PGCTL_SHA=36fb8721a5b0fc017e2e5d47112223e457f6f401cf66ddcf61d5377de772e193
FILES="k1a k4 k5 k6"

stop() { echo "STOP: $*" >&2; exit 90; }
sha() { sha256sum "$1" | cut -c1-64; }

mode=${1:-}
[ "$mode" = --check ] || [ "$mode" = --run ] || stop "usage: run.sh --check | --run"
cd "$REPO" || stop "repository not found"

[ -z "${TEST_DATABASE_ADMIN_URL+x}" ] || stop "TEST_DATABASE_ADMIN_URL is set"
[ -z "${PGOPTIONS+x}" ] || stop "PGOPTIONS is set"
[ "$(git rev-parse HEAD)" = "$COMMIT" ] || stop "HEAD is not $COMMIT"
[ -z "$(git status --porcelain -uall -- apps/api packages tsconfig.base.json package-lock.json .nvmrc)" ] || stop "tested code differs from HEAD"
[ "$(sha "$TGZ")" = "$TGZ_SHA" ] || stop "binary package differs"
[ "$(sha "$BIN/postgres.exe")" = "$POSTGRES_SHA" ] || stop "postgres.exe differs"
[ "$(sha "$BIN/initdb.exe")" = "$INITDB_SHA" ] || stop "initdb.exe differs"
[ "$(sha "$BIN/pg_ctl.exe")" = "$PGCTL_SHA" ] || stop "pg_ctl.exe differs"
VERSION=$("$BIN/postgres.exe" --version) || stop "postgres --version failed"
case "$VERSION" in *" 16."*) ;; *) stop "not PostgreSQL 16: $VERSION" ;; esac
for f in $FILES; do [ ! -e "$D/logs/$f.log" ] || stop "$D/logs/$f.log exists"; done

header() {
  echo "# commit: $COMMIT"
  echo "# uncommitted: $(git status --porcelain -uall | tr '\n' ';')"
  git diff -- package.json apps/web/next-env.d.ts 2>/dev/null | sed 's/^/# diff: /'
  echo "# node: $(node -v)"
  echo "# binary: $VERSION"
  echo "# package sha256: $TGZ_SHA"
  echo "# postgres.exe sha256: $POSTGRES_SHA"
  echo "# run.sh sha256: $(sha "$D/run.sh")"
  echo "# env: LSC_EMBEDDED_PG_BIN_DIR=$BIN, NO_COLOR=1, TEST_DATABASE_ADMIN_URL and PGOPTIONS unset"
  for p in apps/api/test/concurrency apps/api/test/support apps/api/vitest.concurrency.config.ts apps/api/src packages/db; do
    echo "# object $(git rev-parse "HEAD:$p") $p"
  done
}

if [ "$mode" = --check ]; then
  header
  echo "# preconditions: all met. Nothing was run."
  exit 0
fi

export LSC_EMBEDDED_PG_BIN_DIR="$(cygpath -w "$BIN")"
export NO_COLOR=1
mkdir -p "$D/logs" || stop "cannot create the log directory"
cd "$REPO/apps/api" || stop "apps/api not found"
overall=0
for f in $FILES; do
  LOG="$D/logs/$f.log"
  args=(../../node_modules/vitest/vitest.mjs run --config vitest.concurrency.config.ts --reporter=verbose --silent=false "test/concurrency/$f.repro.ts")
  {
    (cd "$REPO" && header)
    printf '# command: node'; printf ' %q' "${args[@]}"; echo
    echo "# start: $(date '+%F %T %z')"
  } > "$LOG"
  node "${args[@]}" >> "$LOG" 2>&1
  rc=$?
  echo "# end: $(date '+%F %T %z')    exit: $rc" >> "$LOG"
  [ $rc -eq 0 ] || overall=$rc
  echo "$f exit=$rc | $(grep -E '^ +Tests ' "$LOG" | tr -s ' ') | log sha256 $(sha "$LOG")" | tee -a "$D/logs/summary.txt"
done
# The exit code is not an R result (PRE-RUN section 2.2): the report writer classifies from the logs.
exit $overall
