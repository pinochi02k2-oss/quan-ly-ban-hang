# The D2 scheduler host (founder decision 2026-12-18; DEPLOYMENT_AND_OPERATIONS §8.1 checklist): one small instance,
# no inbound port (administration through SSM Session Manager), a systemd timer that runs carrier-lookups every 30 s
# from the API image. The admin connection string is fetched from Secrets Manager at each run into a 0600 file on a
# tmpfs and removed afterwards; it is never written to disk, the user data or a log. Off by default.

data "aws_ssm_parameter" "al2023" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64"
}

data "aws_iam_policy_document" "ec2_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "jobs" {
  count              = var.jobs_host_enabled ? 1 : 0
  name               = "${var.name}-jobs"
  assume_role_policy = data.aws_iam_policy_document.ec2_assume.json
}

resource "aws_iam_role_policy_attachment" "jobs_ssm" {
  count      = var.jobs_host_enabled ? 1 : 0
  role       = aws_iam_role.jobs[0].name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_role_policy" "jobs" {
  count = var.jobs_host_enabled ? 1 : 0
  role  = aws_iam_role.jobs[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = [aws_secretsmanager_secret.app.arn, aws_secretsmanager_secret.admin.arn] },
      { Effect = "Allow", Action = ["ecr:GetAuthorizationToken"], Resource = ["*"] },
      { Effect = "Allow", Action = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"], Resource = [aws_ecr_repository.app["lsc-api"].arn] },
      { Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = ["${aws_cloudwatch_log_group.app["jobs"].arn}:*"] },
    ]
  })
}

resource "aws_iam_instance_profile" "jobs" {
  count = var.jobs_host_enabled ? 1 : 0
  name  = "${var.name}-jobs"
  role  = aws_iam_role.jobs[0].name
}

locals {
  jobs_user_data = <<-EOT
    #!/bin/bash
    set -euo pipefail
    dnf install -y docker jq
    systemctl enable --now docker

    cat > /usr/local/bin/lsc-carrier-lookups <<'SCRIPT'
    #!/bin/bash
    # Runs carrier.lookups_due once (D2). The environment file lives on a tmpfs, mode 0600, and is removed on exit.
    set -euo pipefail
    umask 077
    envfile=$(mktemp -p /run lsc-env.XXXXXX)
    trap 'rm -f "$envfile"' EXIT
    for id in ${aws_secretsmanager_secret.app.arn} ${aws_secretsmanager_secret.admin.arn}; do
      aws secretsmanager get-secret-value --region ${var.region} --secret-id "$id" --query SecretString --output text \
        | jq -r 'del(.WEB_API_SECRET) | to_entries[] | "\(.key)=\(.value)"' >> "$envfile"
    done
    printf 'NODE_ENV=production\nAPP_ENV=staging\nKMS_PROVIDER=local\nAUDIT_ANCHOR_STORE=disabled\n' >> "$envfile"
    registry=${split("/", aws_ecr_repository.app["lsc-api"].repository_url)[0]}
    aws ecr get-login-password --region ${var.region} | docker login --username AWS --password-stdin "$registry" >/dev/null
    docker run --rm --read-only --tmpfs /tmp --env-file "$envfile" \
      --log-driver awslogs --log-opt awslogs-region=${var.region} --log-opt awslogs-group=${aws_cloudwatch_log_group.app["jobs"].name} \
      ${local.api_image} dist/cli/carrier-lookups.js
    SCRIPT
    chmod 0755 /usr/local/bin/lsc-carrier-lookups

    cat > /etc/systemd/system/lsc-carrier-lookups.service <<'UNIT'
    [Unit]
    Description=LSC carrier.lookups_due (D2)
    After=docker.service
    Requires=docker.service
    [Service]
    Type=oneshot
    Environment=HOME=/root
    ExecStart=/usr/local/bin/lsc-carrier-lookups
    UNIT

    cat > /etc/systemd/system/lsc-carrier-lookups.timer <<'UNIT'
    [Unit]
    Description=Every 30 s (founder decision 11.B.8b Q3)
    [Timer]
    OnBootSec=1min
    OnUnitActiveSec=30s
    AccuracySec=1s
    [Install]
    WantedBy=timers.target
    UNIT

    systemctl daemon-reload
    systemctl enable --now lsc-carrier-lookups.timer
  EOT
}

resource "aws_instance" "jobs" {
  count                       = var.jobs_host_enabled ? 1 : 0
  ami                         = data.aws_ssm_parameter.al2023.value
  instance_type               = "t3.micro"
  subnet_id                   = aws_subnet.public[0].id
  vpc_security_group_ids      = [aws_security_group.backend.id]
  associate_public_ip_address = true # egress only; the security group has no inbound rule
  iam_instance_profile        = aws_iam_instance_profile.jobs[0].name
  user_data                   = local.jobs_user_data
  user_data_replace_on_change = true

  metadata_options {
    http_tokens = "required"
  }

  root_block_device {
    encrypted   = true
    volume_size = 20
  }

  # A newer Amazon Linux image does not replace a running host; replace it on purpose (tofu apply -replace).
  lifecycle {
    ignore_changes = [ami]
  }

  tags = { Name = "${var.name}-jobs" }
}
