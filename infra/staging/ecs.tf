# ECS on Fargate (x86_64, the platform the CI builds). The web is the only public entry (CloudFront -> ALB -> web);
# the API is reached by the web's server-side BFF through ECS Service Connect (http://api.lsc:3000) and has no public
# address of its own. The worker has no port. One-off tasks (migrations, role provisioning, preflights) use the
# `oneoff` task definition with another command (docs/STAGING_RUNBOOK.md).

locals {
  api_image = "${aws_ecr_repository.app["lsc-api"].repository_url}:${var.image_tag}"
  web_image = "${aws_ecr_repository.app["lsc-web"].repository_url}:${var.image_tag}"

  app_secret_keys = ["DATABASE_URL", "REDIS_URL", "JWT_SECRET", "TOTP_ENCRYPTION_KEY", "PII_ENCRYPTION_KEY", "PII_HMAC_KEY", "CREDENTIAL_ENCRYPTION_KEY", "DATA_KEKS"]
  app_secrets     = [for k in local.app_secret_keys : { name = k, valueFrom = "${aws_secretsmanager_secret.app.arn}:${k}::" }]
  admin_secrets = [
    { name = "DATABASE_ADMIN_URL", valueFrom = "${aws_secretsmanager_secret.admin.arn}:DATABASE_ADMIN_URL::" },
    { name = "APP_DB_PASSWORD", valueFrom = "${aws_secretsmanager_secret.admin.arn}:APP_DB_PASSWORD::" },
  ]
  # Only for the API and the web: with it the API believes the visitor's address that the web passes on (login limits).
  web_api_secret = { name = "WEB_API_SECRET", valueFrom = "${aws_secretsmanager_secret.app.arn}:WEB_API_SECRET::" }
  # APP_ENV allows the simulated carrier, comments, messages and AI. It has to match the label of the database
  # (runbook, step 5), or nothing starts.
  app_environment = [
    { name = "NODE_ENV", value = "production" },
    { name = "APP_ENV", value = "staging" },
    { name = "LOG_LEVEL", value = "info" },
    { name = "KMS_PROVIDER", value = "local" },
    { name = "AUDIT_ANCHOR_STORE", value = "disabled" },
  ]

  # Read-only root file system; /tmp is a task volume.
  logs = { for k, g in aws_cloudwatch_log_group.app : k => {
    logDriver = "awslogs"
    options   = { "awslogs-group" = g.name, "awslogs-region" = var.region, "awslogs-stream-prefix" = k }
  } }
}

resource "aws_ecs_cluster" "main" {
  name = var.name
  setting {
    name  = "containerInsights"
    value = "disabled"
  }
}

resource "aws_service_discovery_http_namespace" "main" {
  name = "lsc"
}

# --- task definitions -----------------------------------------------------------------------------------------------
resource "aws_ecs_task_definition" "api" {
  family                   = "${var.name}-api"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.exec_app.arn
  task_role_arn            = aws_iam_role.task.arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }
  volume { name = "tmp" }
  container_definitions = jsonencode([{
    name                   = "api"
    image                  = local.api_image
    essential              = true
    command                = ["--enable-source-maps", "dist/main.js"]
    portMappings           = [{ name = "http", containerPort = 3000, protocol = "tcp", appProtocol = "http" }]
    environment            = concat(local.app_environment, [{ name = "PORT", value = "3000" }])
    secrets                = concat(local.app_secrets, [local.web_api_secret])
    readonlyRootFilesystem = true
    mountPoints            = [{ sourceVolume = "tmp", containerPath = "/tmp" }]
    logConfiguration       = local.logs["api"]
  }])
}

resource "aws_ecs_task_definition" "worker" {
  family                   = "${var.name}-worker"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.exec_app.arn
  task_role_arn            = aws_iam_role.task.arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }
  volume { name = "tmp" }
  container_definitions = jsonencode([{
    name                   = "worker"
    image                  = local.api_image
    essential              = true
    command                = ["--enable-source-maps", "dist/worker.js"]
    environment            = local.app_environment
    secrets                = local.app_secrets
    readonlyRootFilesystem = true
    mountPoints            = [{ sourceVolume = "tmp", containerPath = "/tmp" }]
    logConfiguration       = local.logs["worker"]
  }])
}

resource "aws_ecs_task_definition" "web" {
  family                   = "${var.name}-web"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.exec_app.arn
  task_role_arn            = aws_iam_role.task.arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }
  volume { name = "tmp" }
  volume { name = "next-cache" }
  container_definitions = jsonencode([{
    name         = "web"
    image        = local.web_image
    essential    = true
    portMappings = [{ name = "http", containerPort = 3001, protocol = "tcp", appProtocol = "http" }]
    environment = [
      { name = "NODE_ENV", value = "production" },
      { name = "PORT", value = "3001" },
      { name = "LSC_API_URL", value = "http://api.lsc:3000/api/v1" },
      # CloudFront and the load balancer each add one entry to X-Forwarded-For. Too large a number lets visitors choose
      # their address: check it after each change of what stands in front of the web (runbook, step 6).
      { name = "LSC_TRUSTED_PROXIES", value = "2" },
    ]
    secrets                = [local.web_api_secret]
    readonlyRootFilesystem = true
    mountPoints = [
      { sourceVolume = "tmp", containerPath = "/tmp" },
      { sourceVolume = "next-cache", containerPath = "/app/apps/web/.next/cache" },
    ]
    logConfiguration = local.logs["web"]
  }])
}

# One-off tasks: the same image with the admin secret too. Run with a command override, for example
# ["../../packages/db/src/cli/migrate.ts"] (see the runbook). No service runs this definition.
resource "aws_ecs_task_definition" "oneoff" {
  family                   = "${var.name}-oneoff"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 512
  memory                   = 1024
  execution_role_arn       = aws_iam_role.exec_oneoff.arn
  task_role_arn            = aws_iam_role.task.arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }
  volume { name = "tmp" }
  container_definitions = jsonencode([{
    name                   = "oneoff"
    image                  = local.api_image
    essential              = true
    command                = ["../../packages/db/src/cli/migrate-status.ts"]
    environment            = local.app_environment
    secrets                = concat(local.app_secrets, local.admin_secrets)
    readonlyRootFilesystem = true
    mountPoints            = [{ sourceVolume = "tmp", containerPath = "/tmp" }]
    logConfiguration       = local.logs["oneoff"]
  }])
}

# The first shop and its owner (docs/STAGING_RUNBOOK.md §6.1): the one-off image and role, plus the owner's password
# from its own secret. Only this definition reads that secret, so no other one-off task sees the password, and the
# `oneoff` tasks still start while the secret is empty. It gets the superuser URL, not APP_DB_PASSWORD.
resource "aws_ecs_task_definition" "bootstrap" {
  family                   = "${var.name}-bootstrap"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 512
  memory                   = 1024
  execution_role_arn       = aws_iam_role.exec_oneoff.arn
  task_role_arn            = aws_iam_role.task.arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }
  volume { name = "tmp" }
  container_definitions = jsonencode([{
    name        = "bootstrap"
    image       = local.api_image
    essential   = true
    command     = ["dist/cli/bootstrap-tenant.js"]
    environment = local.app_environment
    secrets = concat(local.app_secrets, [
      { name = "DATABASE_ADMIN_URL", valueFrom = "${aws_secretsmanager_secret.admin.arn}:DATABASE_ADMIN_URL::" },
      { name = "BOOTSTRAP_OWNER_PASSWORD", valueFrom = "${aws_secretsmanager_secret.bootstrap_owner.arn}:OWNER_PASSWORD::" },
    ])
    readonlyRootFilesystem = true
    mountPoints            = [{ sourceVolume = "tmp", containerPath = "/tmp" }]
    logConfiguration       = local.logs["oneoff"]
  }])
}

# --- services -------------------------------------------------------------------------------------------------------
resource "aws_ecs_service" "api" {
  name            = "api"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.api.arn
  desired_count   = var.api_desired_count
  launch_type     = "FARGATE"

  network_configuration {
    subnets          = aws_subnet.public[*].id
    security_groups  = [aws_security_group.api.id]
    assign_public_ip = true # egress only (no NAT); the security group admits the web tasks only
  }

  service_connect_configuration {
    enabled   = true
    namespace = aws_service_discovery_http_namespace.main.arn
    service {
      port_name = "http"
      client_alias {
        dns_name = "api.lsc"
        port     = 3000
      }
    }
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
}

resource "aws_ecs_service" "worker" {
  name            = "worker"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.worker.arn
  desired_count   = var.worker_desired_count
  launch_type     = "FARGATE"

  network_configuration {
    subnets          = aws_subnet.public[*].id
    security_groups  = [aws_security_group.backend.id]
    assign_public_ip = true
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
}

resource "aws_ecs_service" "web" {
  name            = "web"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.web.arn
  desired_count   = var.web_desired_count
  launch_type     = "FARGATE"

  network_configuration {
    subnets          = aws_subnet.public[*].id
    security_groups  = [aws_security_group.web.id]
    assign_public_ip = true
  }

  service_connect_configuration {
    enabled   = true
    namespace = aws_service_discovery_http_namespace.main.arn
  }

  health_check_grace_period_seconds = 60

  load_balancer {
    target_group_arn = aws_lb_target_group.web.arn
    container_name   = "web"
    container_port   = 3001
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  # The rule connects the target group with the load balancer; ECS refuses a service whose target group has none.
  depends_on = [aws_lb_listener_rule.from_cloudfront]
}
