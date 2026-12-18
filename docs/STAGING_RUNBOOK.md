# Staging runbook (AWS, region Sydney ap-southeast-2): the founder's steps

Version 0.1, 2026-12-18. Written by the agent. **Nothing in this file has been run.** Each step below creates or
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
5. Optional, so that staging is labelled as staging. Simulators stay allowed, because only `production` refuses them:
   `oneoff -e "const {Client}=require('pg');const c=new Client({connectionString:process.env.DATABASE_ADMIN_URL});c.connect().then(()=>c.query(\"UPDATE deployment_environment SET environment='staging'\")).then(()=>c.end())"`

Each must print exit code `0`.

## 6. Start the services
```sh
cd ~/lsc/infra/staging
# In staging.auto.tfvars: image_tag = "<TAG from step 3>", and the three counts = 1.
tofu plan -out staging.plan && tofu apply staging.plan
tofu output -raw url
```
Open the address. The login page should load. There is no user yet: creating the first shop and its owner on
staging is a separate step, which the agent can script once you get here.

## 7. The D2 jobs host (later, when lookups should run by themselves)
Set `jobs_host_enabled = true` in `staging.auto.tfvars`, then plan and apply. Check the log group `/lsc-staging/jobs`: one line per
shop every 30 s. To stop it, set it back to `false` and apply.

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
first use of this procedure is the ONE-06 drill on staging, and its result is to be read with that in mind.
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
- The first shop and user, the data generator for the ONE-06 drill (step 2 of the plan) and the drill itself.
