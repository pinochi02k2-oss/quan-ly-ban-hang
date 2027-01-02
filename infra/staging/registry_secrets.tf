# --- container registry ---------------------------------------------------------------------------------------------
resource "aws_ecr_repository" "app" {
  for_each             = toset(["lsc-api", "lsc-web"])
  name                 = each.key
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration {
    scan_on_push = true
  }
  encryption_configuration {
    encryption_type = "AES256"
  }
}

resource "aws_ecr_lifecycle_policy" "app" {
  for_each   = aws_ecr_repository.app
  repository = each.value.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Keep the 20 newest images"
      selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 20 }
      action       = { type = "expire" }
    }]
  })
}

# --- secrets --------------------------------------------------------------------------------------------------------
# OpenTofu creates the secrets empty; the runbook puts their values (JSON) with the AWS CLI, so no secret value is
# ever in this repository or in the OpenTofu state.
#   app:   DATABASE_URL (role lsc_app), REDIS_URL, JWT_SECRET, TOTP_ENCRYPTION_KEY, PII_ENCRYPTION_KEY, PII_HMAC_KEY,
#          CREDENTIAL_ENCRYPTION_KEY, DATA_KEKS, WEB_API_SECRET (only for the API and the web)
#   admin: DATABASE_ADMIN_URL (the PostgreSQL superuser), APP_DB_PASSWORD (for db:provision-role)
resource "aws_secretsmanager_secret" "app" {
  name                    = "${var.name}/app"
  description             = "LSC staging application environment (JSON); values put by the runbook"
  recovery_window_in_days = 7
}

resource "aws_secretsmanager_secret" "admin" {
  name                    = "${var.name}/admin"
  description             = "LSC staging admin connection for migrations and the D2 jobs host (JSON); values put by the runbook"
  recovery_window_in_days = 7
}

# bootstrap-owner: OWNER_PASSWORD, the first shop owner's password (runbook §6.1). The runbook generates it in
# CloudShell and puts it here; the `bootstrap` task reads it; the founder reads it back to hand it to the owner.
resource "aws_secretsmanager_secret" "bootstrap_owner" {
  name                    = "${var.name}/bootstrap-owner"
  description             = "LSC staging first shop owner's password (JSON); value put by the runbook"
  recovery_window_in_days = 7
}

# --- logs -----------------------------------------------------------------------------------------------------------
resource "aws_cloudwatch_log_group" "app" {
  for_each          = toset(["api", "web", "worker", "oneoff", "jobs"])
  name              = "/${var.name}/${each.key}"
  retention_in_days = var.log_retention_days
}
