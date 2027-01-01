# Staging on AWS (founder decision 2026-12-18, docs/STAGING_OPTIONS.md option A), region Sydney (ap-southeast-2).
# Checked with `tofu fmt` and `tofu validate` on CI. First applied on 2027-01-01 in AWS CloudShell, with the founder's
# go-ahead (docs/STAGING_RUNBOOK.md). No access key exists: CloudShell uses the credentials of the console session.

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
