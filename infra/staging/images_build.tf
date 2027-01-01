# Builds the two images inside AWS and pushes them to ECR (docs/STAGING_RUNBOOK.md §3). Found on the first run
# (2027-01-01): CloudShell cannot build them. Its Docker keeps a full copy of the file system for every layer (storage
# driver `vfs`) and has about 9 GB free; the build needs more than that.
#
# CodeBuild builds the same Dockerfile, from one commit of the public repository. A build runs only when a person or
# the agent starts it: there is no webhook, no schedule and no GitHub credential, so GitHub gets no access to AWS.
# It runs the Dockerfile of that commit with the right to push images, so never name a commit of a stranger's pull request.

resource "aws_cloudwatch_log_group" "images_build" {
  name              = "/${var.name}/images-build"
  retention_in_days = var.log_retention_days
}

data "aws_iam_policy_document" "codebuild_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["codebuild.amazonaws.com"]
    }
  }
}

# The two repositories and the build's own log, nothing else: no secret, no service and no other image.
resource "aws_iam_role" "images_build" {
  name               = "${var.name}-images-build"
  assume_role_policy = data.aws_iam_policy_document.codebuild_assume.json
}

resource "aws_iam_role_policy" "images_build" {
  role = aws_iam_role.images_build.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["ecr:GetAuthorizationToken"], Resource = ["*"] },
      {
        Effect = "Allow"
        Action = [
          "ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:CompleteLayerUpload", "ecr:DescribeImages",
          "ecr:GetDownloadUrlForLayer", "ecr:InitiateLayerUpload", "ecr:PutImage", "ecr:UploadLayerPart",
        ]
        Resource = [for repository in aws_ecr_repository.app : repository.arn]
      },
      { Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = ["${aws_cloudwatch_log_group.images_build.arn}:*"] },
    ]
  })
}

resource "aws_codebuild_project" "images" {
  name           = "${var.name}-images"
  description    = "Builds lsc-api and lsc-web from one commit of the public repository and pushes them to ECR; started by hand"
  service_role   = aws_iam_role.images_build.arn
  build_timeout  = 30
  queued_timeout = 30

  source {
    type            = "GITHUB"
    location        = "https://github.com/pinochi02k2-oss/quan-ly-ban-hang.git"
    git_clone_depth = 0 # the whole history: any commit can be named
    buildspec       = <<-YAML
      version: 0.2
      env:
        shell: bash
      phases:
        build:
          commands:
            - |
              (
                set -euo pipefail
                export DOCKER_BUILDKIT=1
                # The tag is the commit that was built (its first 12 characters), so a tag always says what it holds.
                tag=$(printf '%.12s' "$CODEBUILD_RESOLVED_SOURCE_VERSION")
                registry=${split("/", aws_ecr_repository.app["lsc-api"].repository_url)[0]}
                aws ecr get-login-password | docker login --username AWS --password-stdin "$registry"
                for target in api web; do
                  image="$registry/lsc-$target:$tag"
                  if aws ecr describe-images --repository-name "lsc-$target" --image-ids "imageTag=$tag" >/dev/null 2>&1; then
                    echo "$image is there already (tags are immutable)"
                    continue
                  fi
                  docker build --target "$target" -t "$image" .
                  docker push "$image"
                done
                echo "image tag: $tag"
              )
    YAML
  }

  artifacts {
    type = "NO_ARTIFACTS"
  }

  environment {
    type            = "LINUX_CONTAINER"
    compute_type    = "BUILD_GENERAL1_MEDIUM"
    image           = "aws/codebuild/amazonlinux-x86_64-standard:5.0"
    privileged_mode = true # Docker inside the build; the build's machine is thrown away afterwards
  }

  logs_config {
    cloudwatch_logs {
      group_name = aws_cloudwatch_log_group.images_build.name
    }
  }

  depends_on = [aws_iam_role_policy.images_build]
}
