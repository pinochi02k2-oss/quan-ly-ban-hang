# Staging runbook (AWS, region Sydney ap-southeast-2): the founder's steps

Version 0.2, 2026-12-20 (§8, the ONE-06 drill kit). Written by the agent. **Nothing in this file has been run.** Each step below creates or
changes something real on AWS or costs money, so each is the founder's, or that of a person the founder names
(CLAUDE.md: deploying, real accounts and spending need the founder's explicit permission). The infrastructure code
is `infra/staging` (OpenTofu). The images come from the `Dockerfile`, targets `api` and `web`.

**Where to run it:** AWS CloudShell in `ap-southeast-2` (Sydney), from the AWS console. It has the AWS CLI and the console
session's credentials, so no access key is ever made or stored. The development PC blocks unsigned programs
(Windows Application Control blocked `tofu.exe`), which is one more reason to use CloudShell.

**Cost:** about USD 80–150 a month (somewhat less with the EC2 database than with RDS) while it runs (`docs/STAGING_OPTIONS.md`). Set the budget alert in step 0
before anything else. To stop the cost, see "Pausing and removing" at the end.

## 0. Account and guard rails (console)
1. Create the AWS account. Turn on MFA for the root user and keep the root user for billing only.
2. In IAM Identity Center, or as an IAM user with MFA, create an administrator for daily use, and sign in as that user.
3. In AWS Budgets, create a monthly cost budget of USD 150 with email alerts at 80 % and 100 %.
4. Switch the console region to **Asia Pacific (Sydney) ap-southeast-2** and open CloudShell.

**Region and spending limit (founder decision 2026-12-18).** The account was created in AWS's "projects" sign-up
experience, which assigns each project one region (here Sydney). Singapore would need "advanced features", which
cannot be undone and removes the project's hard spending limit. The founder kept Sydney and the limit:
- the project is on the Paid plan with a **monthly spending limit of 150 USD**: at the limit the project is suspended, not billed further;
- email and console alerts go out at 50, 75 and 90 % of the limit;
- new resources stop being launched about seven days before the limit.

## 1. Tools in CloudShell (once)
```sh
TOFU=1.13.12
curl -sSLO https://github.com/opentofu/opentofu/releases/download/v$TOFU/tofu_${TOFU}_linux_amd64.zip
curl -sSLO https://github.com/opentofu/opentofu/releases/download/v$TOFU/tofu_${TOFU}_SHA256SUMS
grep linux_amd64.zip tofu_${TOFU}_SHA256SUMS | sha256sum -c -      # must print OK
unzip -o tofu_${TOFU}_linux_amd64.zip tofu -d ~/bin && tofu version
# Only after the staging PRs are merged into main (the default branch is what is cloned):
git clone https://github.com/pinochi02k2-oss/quan-ly-ban-hang.git lsc && cd lsc
```
Every CloudShell session (the home folder has 1 GB, and the AWS provider alone is several hundred MB):
```sh
export TF_DATA_DIR=/tmp/tfdata TF_PLUGIN_CACHE_DIR=/tmp/tfplugins; mkdir -p $TF_PLUGIN_CACHE_DIR
cd ~/lsc/infra/staging && tofu init -input=false
```

## 2. Infrastructure, without the services yet
No image exists yet, so the three services start at zero tasks. The variables live in one file,
`staging.auto.tfvars`, which `.gitignore` excludes and OpenTofu reads on every plan and apply. Every later change
(an image tag, counts, the jobs host) is an edit of that file, never a `-var` that a later apply would forget.
```sh
cd ~/lsc/infra/staging
printf 'image_tag = "bootstrap"\napi_desired_count = 0\nweb_desired_count = 0\nworker_desired_count = 0\n' > staging.auto.tfvars
tofu plan -out staging.plan
# Read the plan. It should create the VPC, the PostgreSQL host (EC2) and its S3 backup bucket, ElastiCache, ECR,
# ECS, ALB, CloudFront, the secrets and the logs.
tofu apply staging.plan
tofu output
```
**The state file** (`terraform.tfstate`) stays in `~/lsc/infra/staging`. CloudShell keeps the home folder, but
deletes it after 120 days without use. Download a copy after each apply, keep it private, and never commit it
(`.gitignore` excludes it). The file holds the CloudFront origin marker, but no application secret.
Keep `staging.auto.tfvars` with it. After the first `tofu init`, commit `infra/staging/.terraform.lock.hcl` through
a PR (ask the agent), so that every later run uses the same provider builds.

**The PostgreSQL host** (founder decision 2026-12-18) runs PostgreSQL 16 with a real superuser, as ADR-018 requires; RDS
has none. At first boot, the host:
- initialises the cluster with data checksums;
- turns on TLS with a self-signed certificate;
- archives every WAL segment to the S3 backup bucket;
- takes a base backup, then one every night;
- puts the superuser password into the secret `lsc-staging/db-superuser`.

Wait about five minutes after the apply, then check that the secret has a value:
`aws secretsmanager get-secret-value --secret-id "$(tofu output -raw db_superuser_secret_arn)" --query CreatedDate`.
Do not print the value itself.

## 3. Images
```sh
cd ~/lsc
TAG=$(git rev-parse --short HEAD); echo "image tag: $TAG"   # note it: step 6 puts it in staging.auto.tfvars
API=$(tofu -chdir=infra/staging output -raw ecr_api); WEB=$(tofu -chdir=infra/staging output -raw ecr_web)
aws ecr get-login-password | docker login --username AWS --password-stdin "${API%%/*}"
docker build --target api -t "$API:$TAG" . && docker push "$API:$TAG"
docker build --target web -t "$WEB:$TAG" . && docker push "$WEB:$TAG"
```
If CloudShell has no Docker, or the build runs out of space, stop and tell the agent. The alternative is a GitHub
Actions job that pushes with a short-lived OIDC role. That job needs a separate decision, because it gives CI write
access to AWS.

## 4. Secret values (never in a file in the repository, never in chat)
```sh
cd ~/lsc/infra/staging
DB=$(tofu output -raw db_endpoint); REDIS=$(tofu output -raw redis_endpoint)
SUPER_PW=$(aws secretsmanager get-secret-value --secret-id "$(tofu output -raw db_superuser_secret_arn)" --query SecretString --output text | jq -r .password)
APP_PW=$(openssl rand -base64 30 | tr -d '/+=')
k() { openssl rand -base64 32; }
jq -n --arg db "postgres://lsc_app:$APP_PW@$DB:5432/lsc?sslmode=no-verify" --arg redis "rediss://$REDIS:6379" \
      --arg jwt "$(openssl rand -base64 48)" --arg totp "$(k)" --arg pii "$(k)" --arg hmac "$(k)" --arg cred "$(k)" \
      --arg keks "k1:$(k)" \
  '{DATABASE_URL:$db, REDIS_URL:$redis, JWT_SECRET:$jwt, TOTP_ENCRYPTION_KEY:$totp, PII_ENCRYPTION_KEY:$pii,
    PII_HMAC_KEY:$hmac, CREDENTIAL_ENCRYPTION_KEY:$cred, DATA_KEKS:$keks}' > /tmp/app.json
jq -n --arg admin "postgres://postgres:$SUPER_PW@$DB:5432/lsc?sslmode=no-verify" --arg app "$APP_PW" \
  '{DATABASE_ADMIN_URL:$admin, APP_DB_PASSWORD:$app}' > /tmp/admin.json
aws secretsmanager put-secret-value --secret-id "$(tofu output -raw secret_app_arn)" --secret-string file:///tmp/app.json
aws secretsmanager put-secret-value --secret-id "$(tofu output -raw secret_admin_arn)" --secret-string file:///tmp/admin.json
shred -u /tmp/app.json /tmp/admin.json; unset SUPER_PW APP_PW
```
- `sslmode=no-verify`: the connection is encrypted, but the server's self-signed certificate is not verified. This is a
  stated staging limit.
- Both generated passwords contain only letters and digits, so they need no URL encoding.
- The keys are new and made up. Staging must never hold a production key.

## 5. Database: role, migrations, address data (one-off tasks)
Use this helper for each one-off task. It runs the `oneoff` task definition with a command and waits for it to stop:
```sh
cd ~/lsc/infra/staging
CL=$(tofu output -raw cluster); TD=$(tofu output -raw oneoff_task_definition)
NET=$(tofu output -json oneoff_network | jq -c '{awsvpcConfiguration:{subnets:.subnets,securityGroups:.security_groups,assignPublicIp:"ENABLED"}}')
oneoff() {
  local ov; ov=$(jq -nc --argjson c "$(printf '%s\n' "$@" | jq -R . | jq -sc .)" '{containerOverrides:[{name:"oneoff",command:$c}]}')
  local arn; arn=$(aws ecs run-task --cluster "$CL" --launch-type FARGATE --task-definition "$TD" --network-configuration "$NET" --overrides "$ov" --query 'tasks[0].taskArn' --output text)
  if [ -z "$arn" ] || [ "$arn" = None ]; then echo "run-task started nothing; see its failures"; return 1; fi
  aws ecs wait tasks-stopped --cluster "$CL" --tasks "$arn"
  aws ecs describe-tasks --cluster "$CL" --tasks "$arn" --query 'tasks[0].containers[0].exitCode'
}
```
Then, in this order:
1. `oneoff ../../packages/db/src/cli/provision-role.ts`: creates `lsc_app` with `APP_DB_PASSWORD`.
2. `oneoff ../../packages/db/src/cli/migrate-status.ts`: read-only. Check the log group `/lsc-staging/oneoff`.
3. `oneoff ../../packages/db/src/cli/migrate.ts`: applies every migration, `0040` included (nothing is held any more).
   **This is the first persistent database that takes them.**
   - The agent permission policy gives migrations on a persistent database their own gate (G-SCHEMA). So this step
     needs the founder's explicit go-ahead for this database; record it in `PROJECT_STATUS.md`.
   - Staging holds made-up data only, so FOUNDER_DECISIONS A5 (a human review of `0040` before *real* data) is not
     reached.
   - `provision-role` and `migrate` connect as the superuser `postgres`, which is what ADR-018 asks for.
4. `oneoff ../../packages/db/src/cli/load-admin-units.ts`.
5. Label staging as staging (optional, but required before the ONE-06 drill of §8). Simulators stay allowed, because only `production` refuses them:
   `oneoff -e "const {Client}=require('pg');const c=new Client({connectionString:process.env.DATABASE_ADMIN_URL});c.connect().then(()=>c.query(\"UPDATE deployment_environment SET environment='staging'\")).then(()=>c.end())"`

Each must print exit code `0`.

## 6. Start the services
```sh
cd ~/lsc/infra/staging
# In staging.auto.tfvars: image_tag = "<TAG from step 3>", and the three counts = 1.
tofu plan -out staging.plan && tofu apply staging.plan
tofu output -raw url
```
Open the address. The login page should load. There is no user yet: step 6.1 creates the first shop and its owner.

**A newer build later (not tried yet).** Stop the services for it:
1. In `staging.auto.tfvars`: the new `image_tag`, and the three counts = 0. Apply.
2. Run the helper lines of step 5 again, because the one-off task has a new definition. Then run `migrate` (step 5, point 3).
3. Set the three counts back to 1 and apply.

Some builds ask for more: that an earlier one was in use before, or `oneoff dist/cli/exports-recheck.js` between points 2
and 3, or that the shops know of a change before it comes. See `DEPLOYMENT_AND_OPERATIONS.md` §3, from point 5 on.

### 6.1 The first shop and its owner (one-off task `bootstrap`)
**Before you start**
- The image of step 3 was built from a commit that contains `dist/cli/bootstrap-tenant.js`, and the apply of step 6
  created the `bootstrap` task definition and the empty secret `lsc-staging/bootstrap-owner`.
- The variables `CL` and `NET` of the step 5 helper are set in this CloudShell session.
- **If the ONE-06 drill (§8) has not run yet, run §8 first.** Its generator refuses a database that holds a shop it did
  not make, and a shop cannot be removed. Once this step has run, §8 can only run on a re-created database.

**Run it.** Choose the shop's slug (2–63 characters: `a-z`, `0-9`, `-`), its name, and the owner's e-mail and name:
```sh
cd ~/lsc/infra/staging
# 1. A new random password for the owner, straight into Secrets Manager (never in a file of the repository or in chat).
OWNER_PW=$(openssl rand -base64 30 | tr -d '/+='); jq -n --arg pw "$OWNER_PW" '{OWNER_PASSWORD:$pw}' > /tmp/owner.json
aws secretsmanager put-secret-value --secret-id "$(tofu output -raw secret_bootstrap_owner_arn)" --secret-string file:///tmp/owner.json
shred -u /tmp/owner.json; unset OWNER_PW
# 2. The one-off task. Replace the four values.
BTD=$(tofu output -raw bootstrap_task_definition)
ov=$(jq -nc --arg slug "shop-slug" --arg name "Shop name" --arg email "owner@example.com" --arg owner "Owner name" \
  '{containerOverrides:[{name:"bootstrap",command:["dist/cli/bootstrap-tenant.js","--slug",$slug,"--name",$name,"--owner-email",$email,"--owner-name",$owner]}]}')
arn=$(aws ecs run-task --cluster "$CL" --launch-type FARGATE --task-definition "$BTD" --network-configuration "$NET" --overrides "$ov" --query 'tasks[0].taskArn' --output text)
aws ecs wait tasks-stopped --cluster "$CL" --tasks "$arn"
aws ecs describe-tasks --cluster "$CL" --tasks "$arn" --query 'tasks[0].containers[0].exitCode'
aws logs tail /lsc-staging/oneoff --since 15m --format short --log-stream-name-prefix oneoff/bootstrap
```
- Exit code `0`: the log has one line, `{"tenantId":"…","slug":"…"}`. The shop has every system role and its
  permissions, the owner is its `shop_owner`, the audit holds `tenant.provisioned`, the owner's role record and
  `tenant.bootstrapped`, and the shop has its first data key.
- Exit code `3` (refused, nothing written; the line says why): the database has no label or one other than
  `staging`, `development` or `test`, `production` included (`ENVIRONMENT`), the slug is taken (`SLUG_TAKEN`), or the
  e-mail is already a user (`EMAIL_TAKEN`). Running the same command again is refused as `SLUG_TAKEN`: a second run
  never makes a second shop.
- Exit code `2`: an argument is invalid (the line names the field, never its value); nothing was written, run again.
- Exit code `1`: another error. Read the line before running again: if the error came after the commit (for example
  while making the data key), the shop and owner exist and a new run is refused as `SLUG_TAKEN`. That is safe: the
  application makes a missing data key itself at the shop's first use.
- **Run part 1 (the password) once per shop.** A second run of part 1 replaces the secret's value with a password that
  matches nobody. If that happened, the owner's real password is the previous version:
  `aws secretsmanager get-secret-value --secret-id "$(tofu output -raw secret_bootstrap_owner_arn)" --version-stage AWSPREVIOUS --query SecretString --output text | jq -r .OWNER_PASSWORD`.
- The password is never an argument and is never printed. The e-mail and the names are in the task's overrides, so
  ECS and CloudTrail keep them (the owner's e-mail is personal data: use an address the owner agreed to).

**Hand the password to the owner.** Read it in your own CloudShell, and give it to the owner through a private channel
(never in chat with the agent, never by e-mail in clear text):
```sh
aws secretsmanager get-secret-value --secret-id "$(tofu output -raw secret_bootstrap_owner_arn)" --query SecretString --output text | jq -r .OWNER_PASSWORD
```

**First login of the owner (two-step verification is required).** The owner's role has privileged permissions, so
the application requires TOTP from the first login:
1. Open the staging address, enter the shop slug, the e-mail and the password.
2. The page shows a secret and a link "Mở trong ứng dụng xác thực". Add it to an authenticator app (Google
   Authenticator, Microsoft Authenticator, 1Password, …): open the link on the phone, or type the secret by hand.
3. Enter the 6-digit code the app shows. Two-step verification is now on; every later login asks for a code.
4. The application has no "change my password" page yet, so the password stays the one in the secret. Keep the
   secret; if it leaks, tell the agent (a reset is not built yet).

## 7. The D2 jobs host (later, when lookups should run by themselves)
Set `jobs_host_enabled = true` in `staging.auto.tfvars`, then plan and apply. Check the log group `/lsc-staging/jobs`: one line per
shop every 30 s. To stop it, set it back to `false` and apply.

## 8. The ONE-06 restore drill (founder decision D1, 2026-12-20)
The R-13 switch stays off until this drill has run here (`FOUNDER_DECISIONS_NON_CODE.md` D1). It fills the staging
database with a made-up but realistic data set, dumps it on the database host, restores it into a new database on the
same host, and checks the copy. **Nothing here has been run.** Each step writes to a persistent database or runs on
AWS, so each is the founder's (the agent permission policy gives `db:*` on a persistent database its own gate).

**Before you start**
- Steps 0–6 are done; the image (step 3) was built from a commit that contains `dist/cli/one06-drill.js` and
  `packages/db/src/cli/on-database.ts`.
- The `oneoff` helper of step 5 is defined in this CloudShell session.
- The staging database `lsc` holds **no real shop**, and is labelled `staging` (step 5.5 is required here). The
  generator refuses a database that holds a tenant it did not make, a label other than `staging`, `development` or
  `test` (or none), and a second run; it prints no secret.
- Nothing else writes to `lsc` from 8.1 to the end of 8.3: the jobs host is off (`jobs_host_enabled = false`, step 7)
  and nobody uses the site (or set the three counts to 0). The lookups would touch the UNKNOWN and REQUESTING rows,
  and the source digest of 8.2 would then differ from the copy's.
- A large run can outlast `aws ecs wait tasks-stopped` (about 10 minutes): the helper then stops waiting while the
  task goes on. Run the `wait` and `describe-tasks` lines of the helper again with the same task ARN, or read the log.

**8.1 Fill (one-off task).** Start small, then the realistic size if the first run is fine:
```sh
oneoff dist/cli/one06-drill.js generate --tenants 4 --orders 2500      # about 10 000 orders: the size of the local drill
# a second run is refused on the same database (the counts must stay exact). For the realistic size, use it the first
# time instead:  oneoff dist/cli/one06-drill.js generate --tenants 10 --orders 20000   (about 200 000 orders;
# at most 50 000 orders per tenant, for the 1 GB of the one-off task)
aws logs tail /lsc-staging/oneoff --since 30m --format short | grep '"step":"generate"'
```
Per tenant it writes, through every trigger and foreign key: an owner and a staff user (random passwords, kept
nowhere), a simulated GHN account, a livestream, a main export version with every order approved and one carrier
row per item in every status an API submission can leave while R-13 is off (SUCCEEDED with shipments, FAILED_FINAL,
FAILED_RETRYABLE, UNKNOWN_NEEDS_RECONCILIATION, MANUAL_RECONCILIATION with its system request, REQUESTING; some items
not sent), a second version in which the finally failed orders succeed (a FAILED_FINAL and a live row per order, the
case of `0041`), small versions waiting for approval, rejected, partly approved, superseded, stale and generated, and
an OPEN order hold (with its OPENED event) on one order in a hundred whose row is FAILED_RETRYABLE.
Frozen rows are sealed with the application's own data keys. The `generate` line prints the timings and the
`expected` counts. Exit code `0`; `3` means refused (the line says why). Each tenant is one transaction: if a run
stops half way, the tenants it finished stay (they and their audit records cannot be removed) and every later run is
refused. The way back is to drop and re-create the staging database `lsc` and repeat steps 5 and 8 — a decision of
the founder's, since `lsc` is a persistent database.

**8.2 Summary of the source:** `oneoff dist/cli/one06-drill.js summary`. Note the `digest` and the `ms`.

**8.3 Dump and restore (database host, Session Manager).** EC2 console → the instance `lsc-staging-db` → Connect →
Session Manager, then:
```sh
sudo -i
D=/var/tmp/one06; install -d -o postgres -g postgres -m 0700 $D; df -h /var/tmp     # room for the dump
t() { local s=$SECONDS; "$@"; local rc=$?; echo "rc=$rc seconds=$((SECONDS - s))"; return $rc; }
t sudo -u postgres pg_dump --format=custom --dbname=lsc --file=$D/lsc.dump
ls -l $D/lsc.dump
sudo -u postgres psql -v ON_ERROR_STOP=1 -c 'CREATE DATABASE lsc_drill_copy TEMPLATE template0'   # empty: nothing for the restore to collide with
t sudo -u postgres pg_restore --exit-on-error --jobs=2 --dbname=lsc_drill_copy $D/lsc.dump
t sudo -u postgres vacuumdb --analyze-only --dbname=lsc_drill_copy
sudo -u postgres psql -d lsc_drill_copy -Atc "SELECT pg_size_pretty(pg_database_size('lsc_drill_copy'))"
```
The dump holds no role: `lsc_app` and `postgres` are the same on this host, so the copy keeps their grants and
row-level security. The restore is written to the WAL like any change, and the WAL is archived to S3 (a little cost).
The copy is on the same server, so the transaction numbers in `orders` and `order_items` stay valid. A dump that is
restored into **another** server needs them cleared first (`DEPLOYMENT_AND_OPERATIONS.md` §5).

**8.4 Checks on the copy (one-off tasks, back in CloudShell).** `on-database.ts` runs one read-only command of the
migration package against another database of the same server: only the database name of `DATABASE_ADMIN_URL`
changes. It accepts `migrate-status`, `preflight-0041` and `preflight-o08`, nothing else.
```sh
oneoff ../../packages/db/src/cli/on-database.ts lsc_drill_copy migrate-status   # exit 0 means only "read"; check the lines: pending 0, held none, role compliant
oneoff ../../packages/db/src/cli/on-database.ts lsc_drill_copy preflight-0041   # exit 0: P1 = P2 = P3 = 0
oneoff ../../packages/db/src/cli/on-database.ts lsc_drill_copy preflight-o08    # exit 0: O1 = 0 (every row is newer than 0048)
oneoff dist/cli/one06-drill.js summary --database lsc_drill_copy                # the same digest as 8.2
oneoff dist/cli/one06-drill.js regression --database lsc_drill_copy             # exit 0, "result":"PASS" (--database is required; `lsc` itself is refused)
aws logs tail /lsc-staging/oneoff --since 30m --format short
```
`migrate-status` also prints the system identifier and the database oid of the copy. Note both: the copy has the
host's system identifier and a new database oid, and the behaviour of the migration guard records after a restore is
what the migration design lists as untested.

The regression (as `lsc_app` and as the superuser, on the copy only): R1 row-level security shows each generated
tenant its own orders and no other; R2 a frozen row opens with the restored data key; R3 an item that already
succeeded, submitted again, answers `alreadyDone` with its waybill, the row is unchanged and no audit or outbox row is
written (no carrier call; the
drill's GHN account is simulated, which only `production` refuses; if R3 fails with an adapter refusal instead, note
it under "anything unexpected"); R4 every
audit chain verifies; R5 a second live carrier row for one order is refused by the index of `0041` (rolled back); R6–R8
no invalid index, no constraint left unvalidated, no disabled trigger.

**8.4b Time the two work lists (database host; only once PR #117 is merged).** `GET /order-holds` and
`GET /carrier-results/awaiting-reconciliation` come with PR #117. Neither has a supporting index, so their time at
drill volume decides whether an index migration is needed later. The script runs their two queries (copied from #117)
on the copy, as `lsc_app` inside one generated tenant, read-only and rolled back:
```sh
cd /var/tmp/one06
curl -fsSLO https://raw.githubusercontent.com/pinochi02k2-oss/quan-ly-ban-hang/main/infra/staging/one06-list-timing.sql
T=$(sudo -u postgres psql -d lsc_drill_copy -Atc "SELECT id FROM tenants WHERE starts_with(slug, 'one06-drill-') ORDER BY slug LIMIT 1")
sudo -u postgres psql -d lsc_drill_copy -v ON_ERROR_STOP=1 -v tenant="$T" -f one06-list-timing.sql | tee list-timing.txt
```
Note the scale line (open holds, carrier rows, awaiting rows of that tenant) and, for each list, the `Execution Time`
of its plan and whether it reads the tenant's rows with a sequential scan and a sort. Run it twice: the first run reads
from disk, the second from cache. If the queries of #117 changed after commit `aaaacaa`, the script must be changed
with them first.

**8.5 Clean up (database host):** `sudo -u postgres dropdb lsc_drill_copy; shred -u $D/lsc.dump $D/one06-list-timing.sql` (`shred` is best
effort on a journaling file system; the data is made up). The generated
tenants stay in `lsc` (slugs starting with `one06-drill-`); the generator will refuse to run there again.

**8.6 Report.** Paste this, filled in, to the agent; it goes into `docs/TEST_STRATEGY.md` ONE-06 and a Task Record:
```text
ONE-06 staging drill, <date UTC>, image tag <TAG>
generate: tenants <n>, orders/tenant <n>, ms <n>, exit <0>
summary source: digest <hex>, ms <n>
pg_dump: seconds <n>, dump size <bytes>; pg_restore: seconds <n>, rc <0>; analyze: seconds <n>; copy size <size>
migrate-status (copy): exit <0>, pending <n>, held <none>, role <compliant>, system identifier <id>, database oid <oid>
preflight-0041 (copy): exit <0>, P1/P2/P3 <0/0/0>; preflight-o08 (copy): exit <0>, O1 <0>
summary copy: digest <hex> (same as source: yes/no)
regression (copy): <PASS/FAIL>, checks <n>, failed <n> (<ids of failed checks>)
list timing (copy, after #117): tenant scale <open holds>/<carrier rows>/<awaiting rows>; /order-holds <ms> cold, <ms> warm; /carrier-results/awaiting-reconciliation <ms> cold, <ms> warm; seq scan + sort: <yes/no>
anything unexpected: <text>
```

## Pausing and removing
- **Pause:** set the three counts to 0 in `staging.auto.tfvars` and apply, which stops the Fargate cost. The database host can be stopped
  in the EC2 console; its disk is kept. The load balancer, Redis and CloudFront keep costing a little.
- **Remove:**
  1. Turn off the termination protection of the database host (`disable_api_termination` in `infra/staging/data.tf`, or in
     the console).
  2. Empty the backup bucket, all object versions included (it is versioned; the console's "Empty" does that).
  3. Run `tofu destroy`. The database is gone after that; take a `pg_dump` first if anything should be kept.

## Restoring the database to a point in time (not tested yet)
The migration design records that the behaviour of its guard records after a clone or a restore is untested. The
ONE-06 drill (§8) restores a dump into a new database; it does not exercise this point-in-time procedure, which stays
untested.
1. Set the three counts to 0 in `staging.auto.tfvars` and apply.
2. On the database host (EC2 console, Session Manager, `sudo -i`):
   ```sh
   B=<backup bucket>; T='<UTC target time, e.g. 2026-12-20 03:15:00+00>'
   systemctl stop postgresql
   mv /var/lib/pgsql/data /var/lib/pgsql/data.before-restore
   aws s3 ls s3://$B/base/              # choose the newest base backup older than the target time
   install -d -o postgres -g postgres -m 0700 /var/lib/pgsql/data
   aws s3 cp s3://$B/base/<name>.tar.gz - | gunzip | sudo -u postgres tar -x -C /var/lib/pgsql/data
   cat >> /var/lib/pgsql/data/postgresql.conf <<CONF
   restore_command = 'aws s3 cp --only-show-errors s3://$B/wal/%f %p'
   recovery_target_time = '$T'
   recovery_target_action = 'pause'
   CONF
   sudo -u postgres touch /var/lib/pgsql/data/recovery.signal
   systemctl start postgresql
   ```
3. Check the data at the paused point. Then run `SELECT pg_wal_replay_resume();` as `postgres`, which ends recovery.
   Remove the three recovery lines from `postgresql.conf` and restart PostgreSQL.
4. Check that `lsc_app` still exists and meets the role policy (`oneoff ../../packages/db/src/cli/migrate-status.ts`),
   set the counts back to 1, and apply.

## What is not covered yet
- An image scan or SBOM, and a CI job that pushes images (each needs a decision).
- Alerts beyond the budget.
- Verified TLS to the database (`sslmode=no-verify`, self-signed certificate).
- TLS between CloudFront and the load balancer: the hop runs inside AWS through a VPC origin to an internal load
  balancer, but in HTTP. Encrypting it needs an own domain with a certificate.
- A tested restore of the database host (see above).
- Operating-system and PostgreSQL patching of the database host: by hand, `dnf upgrade` through Session Manager.
- An own domain.
- The first shop and its owner: the `bootstrap` task is written (§6.1) but has not been run on staging. The ONE-06
  drill kit is written (§8) but has not been run on staging either.
- A password change or reset for the owner (the application has neither yet).
