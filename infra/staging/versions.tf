# Staging on AWS (founder decision 2026-12-18, docs/STAGING_OPTIONS.md option A), region Sydney (ap-southeast-2).
# Written by the agent and checked with `tofu validate` on CI only. Nothing here has been applied: `tofu apply`, the
# AWS account and its credentials are the founder's (docs/STAGING_RUNBOOK.md).

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.75"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.9"
    }
  }

  # State: local by default. It holds no application secret (secret values are put by the runbook, and the database
  # superuser password by the database host, not by OpenTofu), but it does hold the infrastructure layout and the
  # CloudFront origin marker. The runbook says where to keep it; an S3 backend can be added later.
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project     = "lsc"
      Environment = "staging"
      ManagedBy   = "opentofu"
    }
  }
}
