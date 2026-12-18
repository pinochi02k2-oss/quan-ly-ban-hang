variable "region" {
  description = "AWS region. Founder decision 2026-12-18: Sydney, the region the AWS project is assigned to (Singapore needs 'advanced features', which removes the 150 USD spending limit)."
  type        = string
  default     = "ap-southeast-2"
}

variable "name" {
  description = "Prefix of every resource name."
  type        = string
  default     = "lsc-staging"
}

variable "vpc_cidr" {
  description = "Address range of the staging VPC."
  type        = string
  default     = "10.40.0.0/16"
}

variable "image_tag" {
  description = "Tag of the lsc-api and lsc-web images in ECR to run (the runbook pushes them; tags are immutable)."
  type        = string
  default     = "bootstrap"
}

variable "db_instance_type" {
  description = "EC2 type of the PostgreSQL host. Small on purpose: staging holds made-up data only."
  type        = string
  default     = "t3.small"
}

variable "db_volume_gb" {
  description = "Encrypted gp3 disk of the PostgreSQL host, in GB."
  type        = number
  default     = 30
}

variable "db_backup_retention_days" {
  description = "Days the WAL archive and the base backups are kept in S3 (the point-in-time recovery window)."
  type        = number
  default     = 14
}

variable "redis_node_type" {
  description = "ElastiCache node type."
  type        = string
  default     = "cache.t4g.micro"
}

variable "api_desired_count" {
  description = "Running API tasks (0 stops the service without deleting it)."
  type        = number
  default     = 1
}

variable "web_desired_count" {
  description = "Running web tasks."
  type        = number
  default     = 1
}

variable "worker_desired_count" {
  description = "Running worker tasks."
  type        = number
  default     = 1
}

variable "jobs_host_enabled" {
  description = "Create the D2 scheduler host (carrier.lookups_due every 30 s). Off until the runbook says to turn it on."
  type        = bool
  default     = false
}

variable "log_retention_days" {
  description = "CloudWatch Logs retention."
  type        = number
  default     = 14
}
