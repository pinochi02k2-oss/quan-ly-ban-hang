# Staging runbook (AWS, region Sydney ap-southeast-2)

Version 1.0, 2027-01-01. **Steps 0 to 6 and the drill of §8 were run on 2027-01-01**
([Task Record](tasks/2027-01-01-staging-first-run.md)), and what did not work as it was written is corrected here.
**Not run yet:** the first shop (§6.1), a new build that brings a migration (§6), the jobs host (§7), pausing and
removing, and the restore to a point in time.

Each step creates or changes something real on AWS or costs money, so it needs the founder's permission (CLAUDE.md).
For staging the founder gave it to the agent on 2026-12-20, within the limit of 150 USD a month. It does not cover
production, a real carrier, payment or social account, or the R-13 switch.

The infrastructure code is `infra/staging` (OpenTofu). The images come from the `Dockerfile`, targets `api` and `web`.
This repository is public, so the address of the site, the account number and the ids of the machines are not written
here; `tofu output` prints what a step needs.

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
unzip -o tofu_${TOFU}_linux_amd64.zip tofu -d ~/bin && ~/bin/tofu version
git clone https://github.com/pinochi02k2-oss/quan-ly-ban-hang.git lsc && cd lsc
```
Every CloudShell session (the home folder has 1 GB, and the AWS provider alone is several hundred MB):
```sh
export PATH="$HOME/bin:$PATH"       # CloudShell does not look in ~/bin by itself
export TF_DATA_DIR=/tmp/tfdata TF_PLUGIN_CACHE_DIR=/tmp/tfplugins; mkdir -p $TF_PLUGIN_CACHE_DIR
cd ~/lsc/infra/staging && tofu init -input=false
```
To work with a newer state of the repository: `cd ~/lsc && git fetch origin && git checkout --detach origin/main`. The
state file and `staging.auto.tfvars` are ignored by git and stay where they are.

## 2. Infrastructure, without the services yet
No image exists yet, so the three services start at zero tasks. The variables live in one file,
`staging.auto.tfvars`, which `.gitignore` excludes and OpenTofu reads on every plan and apply. Every later change
(an image tag, counts, the jobs host) is an edit of that file, never a `-var` that a later apply would forget.
```sh
cd ~/lsc/infra/staging
printf 'image_tag = "bootstrap"\napi_desired_count = 0\nweb_desired_count = 0\nworker_desired_count = 0\n' > staging.auto.tfvars
tofu plan -out staging.plan
# Read the plan. It creates about 80 resources: the VPC, the PostgreSQL host (EC2) and its S3 backup bucket,
# ElastiCache, ECR, CodeBuild, ECS, ALB, CloudFront, the secrets and the logs. It changes and destroys nothing.
tofu apply staging.plan
tofu output
```
**The state file** (`terraform.tfstate`) stays in `~/lsc/infra/staging`. CloudShell keeps the home folder, but
deletes it after 120 days without use. Keep a copy after each apply (`cp terraform.tfstate ~/tfstate-<n>.json`), keep
it private, and never commit it (`.gitignore` excludes it). The file holds the CloudFront origin marker, but no
application secret. Keep `staging.auto.tfvars` with it. The lock file `infra/staging/.terraform.lock.hcl` is in the
repository since the first run, so every later run uses the same provider builds.

**How long it takes:** the slowest parts were the VPC origin of CloudFront (9 minutes) and Redis (7 minutes). The
database host is created after its network and its rights, because it needs both at its first boot.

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
The CodeBuild project `lsc-staging-images` (`infra/staging/images_build.tf`) builds both images inside AWS, from one
commit of the public repository, and pushes them to ECR. A build runs only when somebody starts it. There is no
webhook, and GitHub gets no access to AWS.
```sh
cd ~/lsc/infra/staging
COMMIT=$(git rev-parse HEAD)          # all 40 characters; which commit it may be: see below
ID=$(aws codebuild start-build --project-name "$(tofu output -raw images_build_project)" --source-version "$COMMIT" --query build.id --output text)
# After about two minutes this must say SUCCEEDED:
aws codebuild batch-get-builds --ids "$ID" --query 'builds[0].[buildStatus,currentPhase]' --output text
echo "image tag: ${COMMIT:0:12}"      # note it: step 5 puts it in staging.auto.tfvars
```
- **Only a commit of our own branches whose checks on GitHub are green.** The build runs the `Dockerfile` of that commit
  with the right to push images, and it does not look at the checks. The repository is public, so GitHub also holds
  commits of pull requests that strangers open: never one of those.
- The tag is the first 12 characters of the commit, so it says what the image holds. Tags are immutable. The log is in
  `/lsc-staging/images-build`.
- CloudShell cannot build the images: its Docker keeps a full copy of the file system for every layer and has about
  9 GB free. That was tried first, on 2027-01-01.

## 4. Secret values (never in a file in the repository, never in chat)
**Once only.** A second run would replace every key and the password of the application, and nothing that is stored
could be read any more.
```sh
cd ~/lsc/infra/staging; umask 077
DB=$(tofu output -raw db_endpoint); REDIS=$(tofu output -raw redis_endpoint)
SUPER_PW=$(aws secretsmanager get-secret-value --secret-id "$(tofu output -raw db_superuser_secret_arn)" --query SecretString --output text | jq -r .password)
APP_PW=$(openssl rand -base64 30 | tr -d '/+=')
k() { openssl rand -base64 32; }
jq -n --arg db "postgres://lsc_app:$APP_PW@$DB:5432/lsc?sslmode=no-verify" --arg redis "rediss://$REDIS:6379" \
      --arg jwt "$(openssl rand -base64 48)" --arg totp "$(k)" --arg pii "$(k)" --arg hmac "$(k)" --arg cred "$(k)" \
      --arg keks "k1:$(k)" --arg web "$(openssl rand -hex 32)" \
  '{DATABASE_URL:$db, REDIS_URL:$redis, JWT_SECRET:$jwt, TOTP_ENCRYPTION_KEY:$totp, PII_ENCRYPTION_KEY:$pii,
    PII_HMAC_KEY:$hmac, CREDENTIAL_ENCRYPTION_KEY:$cred, DATA_KEKS:$keks, WEB_API_SECRET:$web}' > /tmp/app.json
jq -n --arg admin "postgres://postgres:$SUPER_PW@$DB:5432/lsc?sslmode=no-verify" --arg app "$APP_PW" \
  '{DATABASE_ADMIN_URL:$admin, APP_DB_PASSWORD:$app}' > /tmp/admin.json
aws secretsmanager put-secret-value --secret-id "$(tofu output -raw secret_app_arn)" --secret-string file:///tmp/app.json
aws secretsmanager put-secret-value --secret-id "$(tofu output -raw secret_admin_arn)" --secret-string file:///tmp/admin.json
jq -r 'to_entries[] | "\(.key) \(.value | length)"' /tmp/app.json /tmp/admin.json     # the names and the lengths, no value
shred -u /tmp/app.json /tmp/admin.json; unset SUPER_PW APP_PW
```
- `sslmode=no-verify`: the connection is encrypted, but the server's self-signed certificate is not verified. This is a
  stated staging limit.
- Both generated passwords contain only letters and digits, so they need no URL encoding.
- The keys are new and made up. Staging must never hold a production key.

**Adding one key later.** These lines add `WEB_API_SECRET` to a secret that was made without it, as on 2027-01-01, and
change nothing else. They refuse when the key is already there. **Run them before the apply of a build that needs the
key:** without it ECS cannot start the API and the web. Not tried yet.
```sh
cd ~/lsc/infra/staging; umask 077; A=$(tofu output -raw secret_app_arn)
aws secretsmanager get-secret-value --secret-id "$A" --query SecretString --output text > /tmp/old.json
jq -e --arg v "$(openssl rand -hex 32)" 'if has("WEB_API_SECRET") then error("it is already there") else . + {WEB_API_SECRET:$v} end' /tmp/old.json > /tmp/new.json \
  && aws secretsmanager put-secret-value --secret-id "$A" --secret-string file:///tmp/new.json --query VersionId
jq -r 'to_entries[] | "\(.key) \(.value | length)"' /tmp/new.json     # one name more than before, no value
shred -u /tmp/old.json /tmp/new.json
```

## 5. Database: role, migrations, address data (one-off tasks)
**First the image:** in `staging.auto.tfvars` set `image_tag` to the tag of step 3, leave the three counts at 0, then plan
and apply. A one-off task starts from the same image; with the tag `bootstrap` it finds none.

Put these two helpers into a file (`~/helpers.sh`) and load it in each session with `. ~/helpers.sh`, and again after
each apply that changes the image, because the task definition is a new one then. `oneoff` runs the `oneoff` task
definition with a command, waits until it has stopped, and prints its log and its exit code. `onhost` runs a script
as root on the database host, through Systems Manager, so nobody has to type in a session there.
```sh
cd ~/lsc/infra/staging || return
CL=$(tofu output -raw cluster); TD=$(tofu output -raw oneoff_task_definition)
NET=$(tofu output -json oneoff_network | jq -c '{awsvpcConfiguration:{subnets:.subnets,securityGroups:.security_groups,assignPublicIp:"ENABLED"}}')
oneoff() {
  local ov arn s
  ov=$(jq -nc --argjson env "${TASK_ENV:-[]}" --argjson c "$(printf '%s\n' "$@" | jq -R . | jq -sc .)" '{containerOverrides:[{name:"oneoff",command:$c,environment:$env}]}')
  arn=$(aws ecs run-task --cluster "$CL" --launch-type FARGATE --task-definition "$TD" --network-configuration "$NET" --overrides "$ov" --query 'tasks[0].taskArn' --output text)
  if [ -z "$arn" ] || [ "$arn" = None ]; then echo "run-task started nothing; see its failures"; return 1; fi
  echo "task ${arn##*/}"; sleep 5
  until aws ecs wait tasks-stopped --cluster "$CL" --tasks "$arn" 2>/dev/null; do     # it gives up after ten minutes
    s=$(aws ecs describe-tasks --cluster "$CL" --tasks "$arn" --query 'tasks[0].lastStatus' --output text) || return 1
    if [ "$s" = None ]; then echo "AWS does not know this task any more"; return 1; fi
    echo "$s $(date -u +%T)"; sleep 5
  done
  aws logs get-log-events --log-group-name /lsc-staging/oneoff --log-stream-name "oneoff/oneoff/${arn##*/}" --start-from-head --query 'events[].message' --output text | tr '\t' '\n' | tail -"${SHOW:-25}"
  aws ecs describe-tasks --cluster "$CL" --tasks "$arn" --query 'tasks[0].[containers[0].exitCode,stoppedReason]' --output text
}
DBHOST=$(aws ec2 describe-instances --filters Name=tag:Name,Values=lsc-staging-db Name=instance-state-name,Values=running --query 'Reservations[0].Instances[0].InstanceId' --output text)
onhost() {
  local id s
  jq -Rs '{commands:[.]}' "$1" > /tmp/onhost.json
  id=$(aws ssm send-command --instance-ids "$DBHOST" --document-name AWS-RunShellScript --parameters file:///tmp/onhost.json --query Command.CommandId --output text) || return 1
  while sleep 5; do
    s=$(aws ssm get-command-invocation --command-id "$id" --instance-id "$DBHOST" --query Status --output text) || return 1
    case $s in Pending|InProgress|Delayed) ;; *) break ;; esac
  done
  aws ssm get-command-invocation --command-id "$id" --instance-id "$DBHOST" --query '[Status,StandardOutputContent,StandardErrorContent]' --output text
}
```
Neither helper cuts long lines, but `onhost` shows at most the first 24,000 characters. Print no secret with them: AWS
keeps what a task or a script writes.

Then, in this order:
1. `oneoff ../../packages/db/src/cli/provision-role.ts`: creates `lsc_app` with `APP_DB_PASSWORD`.
2. `oneoff ../../packages/db/src/cli/migrate-status.ts`: read-only.
3. `oneoff ../../packages/db/src/cli/migrate.ts`: applies every migration, `0040` included (nothing is held any more).
   **This was the first persistent database that took them:** 69 migrations, `0001` to `0069`, on 2027-01-01.
   - The agent permission policy gives migrations on a persistent database their own gate (G-SCHEMA). The founder's
     go-ahead for this database is recorded in `PROJECT_STATUS.md`.
   - Staging holds made-up data only, so FOUNDER_DECISIONS A5 (a human review of `0040` before *real* data) is not
     reached.
   - `provision-role` and `migrate` connect as the superuser `postgres`, which is what ADR-018 asks for.
4. `oneoff ../../packages/db/src/cli/load-admin-units.ts`.
5. Label the database as staging. Without it no service starts, and no command that starts the application (below). It prints `[{"environment":"staging"}]`:
   `oneoff -e "const {Client}=require('pg');const c=new Client({connectionString:process.env.DATABASE_ADMIN_URL});c.connect().then(()=>c.query(\"UPDATE deployment_environment SET environment='staging' RETURNING environment\")).then(r=>console.log(JSON.stringify(r.rows))).then(()=>c.end())"`

Each must print exit code `0`.

**Staging uses the simulators** for the carrier, the comments of a platform, messages and AI, until there is a sandbox
(Founder Decision 2027-01-01, Q12 of Phase 13; ADR-010 point 3a). No message leaves LSC, and no real parcel is made.
- It takes two things: `APP_ENV=staging`, which `infra/staging` gives to every task, and the label of point 5. If they
  differ, the process ends with `APP_ENV is "staging", but the database is labelled …`. Commands that only work on the
  database do not ask: points 1 to 4, `audit-verify`, `job-schedules` and the seed. They send nothing anywhere.
- A simulated key service and a simulated anchor store stay refused.
- Comments are typed in. Those of the simulated platform come through a webhook, and nobody outside reaches the API.

## 6. Start the services
```sh
cd ~/lsc/infra/staging
# In staging.auto.tfvars: the three counts = 1.
tofu plan -out staging.plan && tofu apply staging.plan
aws ecs wait services-stable --cluster "$CL" --services api web worker
U=$(tofu output -raw url)
curl -s -o /dev/null -w '%{http_code}\n' "$U/login"                                                                 # 200
curl -s -X POST -H 'Content-Type: application/json' -H "Origin: $U" -d '{}' "$U/bff/login"; echo                     # VALIDATION_FAILED: the web reaches the API
curl -s -X POST -H 'Content-Type: application/json' -H 'Origin: https://evil.example' -d '{}' "$U/bff/login"; echo   # FORBIDDEN_ORIGIN
```
- `FORBIDDEN_ORIGIN` for the address of the site itself means that nobody can log in. The web compares `Origin` with the
  `Host` header of the request, so whatever stands in front of it has to pass `Host` on unchanged. CloudFront and the
  load balancer do.
- There is no user yet: step 6.1 creates the first shop and its owner.

**Check that the limits count visitors,** once after the first build with `WEB_API_SECRET`, and after each change of what
stands in front of the web (not run yet). Send 31 wrong codes within a minute, each with another made-up address, and then
at once one more from **another network** (a phone without Wi-Fi, for example):
```sh
for i in $(seq 31); do curl -s -o /dev/null -w '%{http_code} ' -X POST -H 'Content-Type: application/json' -H "Origin: $U" \
  -H "X-Forwarded-For: 198.51.100.$i" -d '{"mfaToken":"wrong","code":"000000"}' "$U/bff/login/mfa"; done; echo
```
| What is seen | Meaning |
|---|---|
| The 31st is refused (429), the other network is not | Right |
| The 31st is refused, and so is the other network | All visitors share one counter: a setting is missing, or the two sides have different secrets |
| Nothing is refused | `LSC_TRUSTED_PROXIES` is wrong. Wait a minute and send the 31 again **without** the line `X-Forwarded-For` |
| … and now the 31st is refused | **The number is too large: visitors choose their address. Correct it at once** |
| … and still nothing is refused | The number is too small: what is counted is the machines of CloudFront, which change |

The web says once in its log when a setting is missing, and the API when a proof is wrong.

**A newer build later, without a migration** (done once, on 2027-01-01). Read `DEPLOYMENT_AND_OPERATIONS.md` §3, from
point 5 on, whether this build asks for more. Build the image (step 3), put its tag into `staging.auto.tfvars`, plan and
apply. ECS starts the new tasks before it stops the old ones.

**With a migration (not tried yet).** Stop the services for it:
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
- The ONE-06 drill (§8) has run, so a shop may come now. On a re-created database, run §8 first: its generator refuses
  a database that holds a shop it did not make, and a shop cannot be removed.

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
- Exit code `3` (refused, nothing written; the line says why): the slug is taken (`SLUG_TAKEN`), or the
  e-mail is already a user (`EMAIL_TAKEN`). Running the same command again is refused as `SLUG_TAKEN`: a second run
  never makes a second shop.
- Exit code `2`: an argument is invalid (the line names the field, never its value); nothing was written, run again.
- Exit code `1`: another error. If the label of the database is not `staging`, the log says `EnvironmentMismatch: APP_ENV is …`
  and has no JSON line; nothing was written (step 5). Read the line before running again: if the error came after the commit (for example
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

Not tried yet. Know one thing before: the ten made-up shops of §8 are still in the database, with 10,000 parcels whose
result is unknown. The job asks the simulated carrier about them, at most 50 in a run for each shop, and the carrier knows
none. So it closes these attempts as `FAILED_RETRYABLE`. Nothing is sent. For the first runs the lines of these shops
stand between those of a shop that somebody really tests with.

## 8. The ONE-06 restore drill (founder decision D1, 2026-12-20)
The R-13 switch stays off until this drill has run here (`FOUNDER_DECISIONS_NON_CODE.md` D1). It fills the staging
database with a made-up but realistic data set, dumps it on the database host, restores it into a new database on the
same host, and checks the copy. Each step writes to a persistent database or runs on AWS (the agent permission policy
gives `db:*` on a persistent database its own gate).

**Run on 2027-01-01: passed, with one remark.** The copy has the same digest as the source, and all 36 checks of the
regression pass. Ten of them (R3) need the simulated carrier, which staging did not have then, so they passed only after
the regression was run with `NODE_ENV=development` for that one task. Now it has one (step 5). The filled-in report is in the
[Task Record](tasks/2027-01-01-staging-first-run.md). The generated shops stay in the database, so the drill can only
run again on a re-created one.

**Before you start**
- Steps 0–6 are done; the image (step 3) was built from a commit that contains `dist/cli/one06-drill.js` and
  `packages/db/src/cli/on-database.ts`.
- The helpers of step 5 are loaded in this CloudShell session.
- The staging database `lsc` holds **no real shop**, and is labelled `staging` (step 5.5 is required here). The
  generator refuses a database that holds a tenant it did not make, a label other than `staging`, `development` or
  `test` (or none), and a second run; it prints no secret.
- Nothing else writes to `lsc` from 8.1 to the end of 8.3: the jobs host is off (`jobs_host_enabled = false`, step 7)
  and nobody uses the site (or set the three counts to 0). The lookups would touch the UNKNOWN and REQUESTING rows,
  and the source digest of 8.2 would then differ from the copy's.
- `aws ecs wait tasks-stopped` gives up after about 10 minutes, so the helper asks again until the task has stopped.

**8.1 Fill (one-off task).** Start small, then the realistic size if the first run is fine:
```sh
oneoff dist/cli/one06-drill.js generate --tenants 4 --orders 2500      # about 10 000 orders: the size of the local drill
# a second run is refused on the same database (the counts must stay exact). For the realistic size, use it the first
# time instead:  oneoff dist/cli/one06-drill.js generate --tenants 10 --orders 20000   (about 200 000 orders;
# at most 50 000 orders per tenant, for the 1 GB of the one-off task)
```
The realistic size took a little over four minutes.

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

**8.3 Dump and restore (database host):**
```sh
cat > ~/drill-restore.sh <<'EOF'
#!/bin/bash
cd /var/tmp
D=/var/tmp/one06; install -d -o postgres -g postgres -m 0700 $D; df -h /var/tmp     # room for the dump
t() { local s=$SECONDS; "$@"; local rc=$?; echo "$4 rc=$rc seconds=$((SECONDS - s))"; return $rc; }
t sudo -u postgres pg_dump --format=custom --dbname=lsc --file=$D/lsc.dump || exit 1
ls -l $D/lsc.dump
sudo -u postgres psql -v ON_ERROR_STOP=1 -c 'CREATE DATABASE lsc_drill_copy TEMPLATE template0' || exit 1   # empty: nothing for the restore to collide with
t sudo -u postgres pg_restore --exit-on-error --jobs=2 --dbname=lsc_drill_copy $D/lsc.dump || exit 1
t sudo -u postgres vacuumdb --analyze-only --dbname=lsc_drill_copy || exit 1
sudo -u postgres psql -d lsc_drill_copy -Atc "SELECT pg_size_pretty(pg_database_size('lsc_drill_copy'))"
EOF
onhost ~/drill-restore.sh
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
# exit 0, "result":"PASS" (--database is required; `lsc` itself is refused):
SHOW=40 oneoff dist/cli/one06-drill.js regression --database lsc_drill_copy
```
**No special setting any more.** R3 submits a parcel again that a simulated account has sent already, so it needs the
simulated carrier, and staging has it now. The copy brings its label `staging` along. `NODE_ENV=development`, which the
first run used here, would be refused next to `APP_ENV`. Not run again since the change. A regression that failed has
written refusals into the copy: restore it again (`dropdb`, then 8.3 without the dump) before the next one.

`migrate-status` also prints the system identifier and the database oid of the copy. Note both: the copy has the
host's system identifier and a new database oid, and the behaviour of the migration guard records after a restore is
what the migration design lists as untested.

The regression (as `lsc_app` and as the superuser, on the copy only): R1 row-level security shows each generated
tenant its own orders and no other; R2 a frozen row opens with the restored data key; R3 an item that already
succeeded, submitted again, answers `alreadyDone` with its waybill, the row is unchanged and no audit or outbox row is
written (no carrier call); R4 every audit chain verifies; R5 a second live carrier row for one order is refused by the
index of `0041` (rolled back); R6–R8 no invalid index, no constraint left unvalidated, no disabled trigger.

**8.4b Time the two work lists (database host).** `GET /order-holds` and `GET /carrier-results/awaiting-reconciliation`
have no index of their own, so their time at drill volume decides whether one is needed. The script
`infra/staging/one06-list-timing.sql` runs their two queries on the copy, as `lsc_app` inside one generated tenant,
read-only and rolled back. Compare it with the code first (`listPage` of the hold repository, `awaitingPage` of the
resolution repository); it must be the same query.
```sh
{ echo '#!/bin/bash'; echo 'cd /var/tmp/one06 || exit 1'; echo "cat > one06-list-timing.sql <<'SQLEND'"
  cat ~/lsc/infra/staging/one06-list-timing.sql; echo SQLEND; echo 'chown postgres one06-list-timing.sql'
  cat <<'EOF'
T=$(sudo -u postgres psql -d lsc_drill_copy -Atc "SELECT id FROM tenants WHERE starts_with(slug, 'one06-drill-') ORDER BY slug LIMIT 1")
for n in 1 2; do echo "RUN $n"; sudo -u postgres psql -d lsc_drill_copy -v ON_ERROR_STOP=1 -v tenant="$T" -f one06-list-timing.sql; done
EOF
} > ~/drill-timing.sh
onhost ~/drill-timing.sh
```
Look at the scale line (open holds, carrier rows, awaiting rows of that tenant) and, for each list, at the
`Execution Time` and at what is read with a sequential scan. The first run reads from disk, the second from memory.

**8.5 Clean up (database host),** with `onhost` and a script of these lines:
```sh
cd /var/tmp
sudo -u postgres dropdb lsc_drill_copy
shred -u /var/tmp/one06/lsc.dump /var/tmp/one06/one06-list-timing.sql   # best effort on a journaling file system; the data is made up
rmdir /var/tmp/one06
```
The generated tenants stay in `lsc` (slugs starting with `one06-drill-`); the generator refuses to run there again.

**8.6 Report.** It goes, filled in, into `docs/TEST_STRATEGY.md` ONE-06 and a Task Record:
```text
ONE-06 staging drill, <date UTC>, image tag <TAG>
generate: tenants <n>, orders/tenant <n>, ms <n>, exit <0>
summary source: digest <hex>, ms <n>
pg_dump: seconds <n>, dump size <bytes>; pg_restore: seconds <n>, rc <0>; analyze: seconds <n>; copy size <size>
migrate-status (copy): exit <0>, pending <n>, held <none>, role <compliant>, system identifier <id>, database oid <oid>
preflight-0041 (copy): exit <0>, P1/P2/P3 <0/0/0>; preflight-o08 (copy): exit <0>, O1 <0>
summary copy: digest <hex> (same as source: yes/no)
regression (copy): <PASS/FAIL>, checks <n>, failed <n> (<ids of failed checks>)
list timing (copy): tenant scale <open holds>/<carrier rows>/<awaiting rows>; /order-holds <ms> cold, <ms> warm; /carrier-results/awaiting-reconciliation <ms> cold, <ms> warm; seq scan + sort: <yes/no>
anything unexpected: <text>
```

## Pausing and removing (not tried yet)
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
- **The state file is only in CloudShell's home folder** and copies of it beside it. An S3 backend would end that.
- **Real carriers and platforms.** Staging has only the simulated ones (step 5).
- **The simulated platform cannot send its comments here,** because nobody outside reaches the webhook route of the API.
- Signing the images, and attaching their SBOM. ECR scans each pushed image; nobody reads the result yet.
- Alerts beyond the budget.
