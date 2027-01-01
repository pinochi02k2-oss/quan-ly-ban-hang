output "url" {
  description = "The staging address (HTTPS)."
  value       = "https://${aws_cloudfront_distribution.main.domain_name}"
}

output "ecr_api" {
  value = aws_ecr_repository.app["lsc-api"].repository_url
}

output "ecr_web" {
  value = aws_ecr_repository.app["lsc-web"].repository_url
}

output "images_build_project" {
  description = "CodeBuild project that builds and pushes the two images (runbook §3)."
  value       = aws_codebuild_project.images.name
}

output "cluster" {
  value = aws_ecs_cluster.main.name
}

output "oneoff_task_definition" {
  value = aws_ecs_task_definition.oneoff.family
}

output "bootstrap_task_definition" {
  value = aws_ecs_task_definition.bootstrap.family
}

output "oneoff_network" {
  description = "Network settings for `aws ecs run-task` of a one-off task."
  value = {
    subnets         = aws_subnet.public[*].id
    security_groups = [aws_security_group.backend.id]
  }
}

output "secret_app_arn" {
  value = aws_secretsmanager_secret.app.arn
}

output "secret_admin_arn" {
  value = aws_secretsmanager_secret.admin.arn
}

output "secret_bootstrap_owner_arn" {
  value = aws_secretsmanager_secret.bootstrap_owner.arn
}

output "db_endpoint" {
  description = "Private address of the PostgreSQL host."
  value       = aws_instance.db.private_ip
}

output "db_superuser_secret_arn" {
  description = "Secret holding the PostgreSQL superuser password (put by the host at first boot)."
  value       = aws_secretsmanager_secret.db_superuser.arn
}

output "db_backup_bucket" {
  value = aws_s3_bucket.db_backups.bucket
}

output "redis_endpoint" {
  value = aws_elasticache_replication_group.main.primary_endpoint_address
}
