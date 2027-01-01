# PostgreSQL 16 on its own EC2 instance (founder decision 2026-12-18). ADR-018 requires a real superuser to provision
# lsc_app and to migrate, and a managed RDS database has none, so it would be refused (ADR-018 D3, D4 and
# "Hosting"). Backups give point-in-time recovery without a managed service:
#   - every WAL segment is archived to S3 (archive_command, at most 5 minutes old: archive_timeout);
#   - a base backup (pg_basebackup, tar) goes to S3 every night;
#   - S3 keeps both for 14 days.
# The point-in-time restore procedure is in docs/STAGING_RUNBOOK.md and has not been tested; the ONE-06 drill (runbook
# §8) is a pg_dump/pg_restore into a new database on this host, not that procedure. Redis is ElastiCache (no superuser question there).

resource "aws_s3_bucket" "db_backups" {
  bucket_prefix = "${var.name}-db-backups-"
}

resource "aws_s3_bucket_public_access_block" "db_backups" {
  bucket                  = aws_s3_bucket.db_backups.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "db_backups" {
  bucket = aws_s3_bucket.db_backups.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_versioning" "db_backups" {
  bucket = aws_s3_bucket.db_backups.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "db_backups" {
  bucket = aws_s3_bucket.db_backups.id
  rule {
    id     = "expire"
    status = "Enabled"
    filter {}
    expiration {
      days = var.db_backup_retention_days
    }
    noncurrent_version_expiration {
      noncurrent_days = 7
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 2
    }
  }
  rule {
    id     = "delete-markers"
    status = "Enabled"
    filter {}
    expiration {
      expired_object_delete_marker = true
    }
  }
}

# The superuser password is made on the host at first boot and put here by the host; it is never in this
# repository, the user data or the OpenTofu state.
resource "aws_secretsmanager_secret" "db_superuser" {
  name                    = "${var.name}/db-superuser"
  description             = "PostgreSQL superuser password of the staging database host (JSON {password}); put by the host"
  recovery_window_in_days = 7
}

resource "aws_iam_role" "db" {
  name               = "${var.name}-db"
  assume_role_policy = data.aws_iam_policy_document.ec2_assume.json
}

resource "aws_iam_role_policy_attachment" "db_ssm" {
  role       = aws_iam_role.db.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_role_policy" "db" {
  role = aws_iam_role.db.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["s3:PutObject", "s3:GetObject", "s3:AbortMultipartUpload"], Resource = ["${aws_s3_bucket.db_backups.arn}/*"] },
      { Effect = "Allow", Action = ["s3:ListBucket"], Resource = [aws_s3_bucket.db_backups.arn] },
      { Effect = "Allow", Action = ["secretsmanager:PutSecretValue"], Resource = [aws_secretsmanager_secret.db_superuser.arn] },
    ]
  })
}

resource "aws_iam_instance_profile" "db" {
  name = "${var.name}-db"
  role = aws_iam_role.db.name
}

# The host may leave to the internet (packages, S3, Secrets Manager); nothing comes in except PostgreSQL from the
# application security groups (the `data` group).
resource "aws_security_group" "db_host" {
  name        = "${var.name}-db-host"
  description = "Database host: egress only"
  vpc_id      = aws_vpc.main.id
}

resource "aws_vpc_security_group_egress_rule" "db_host_all" {
  security_group_id = aws_security_group.db_host.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
}

locals {
  db_user_data = <<-EOT
    #!/bin/bash
    set -euo pipefail
    dnf install -y postgresql16-server postgresql16 jq
    export PGSETUP_INITDB_OPTIONS="--data-checksums --auth-local=peer --auth-host=scram-sha-256"
    postgresql-setup --initdb
    PGDATA=/var/lib/pgsql/data

    # TLS with a self-signed certificate (clients use sslmode=no-verify on staging; see the runbook).
    openssl req -new -x509 -days 825 -nodes -subj "/CN=${var.name}-db" -keyout $PGDATA/server.key -out $PGDATA/server.crt
    chown postgres:postgres $PGDATA/server.key $PGDATA/server.crt
    chmod 0600 $PGDATA/server.key

    cat >> $PGDATA/postgresql.conf <<'CONF'
    listen_addresses = '*'
    ssl = on
    password_encryption = 'scram-sha-256'
    wal_level = replica
    archive_mode = on
    archive_command = '/usr/local/bin/lsc-wal-archive %p %f'
    archive_timeout = 300
    log_min_duration_statement = 1000
    CONF
    # Only TLS connections from the VPC, with a password; the local superuser through the Unix socket (peer).
    cat > $PGDATA/pg_hba.conf <<'HBA'
    local   all           all                     peer
    local   replication   all                     peer
    hostssl all           all   ${var.vpc_cidr}   scram-sha-256
    HBA

    cat > /usr/local/bin/lsc-wal-archive <<'SCRIPT'
    #!/bin/bash
    exec aws s3 cp --only-show-errors "$1" "s3://${aws_s3_bucket.db_backups.bucket}/wal/$2"
    SCRIPT
    cat > /usr/local/bin/lsc-base-backup <<'SCRIPT'
    #!/bin/bash
    set -euo pipefail
    stamp=$(date -u +%Y%m%dT%H%M%SZ)
    sudo -u postgres pg_basebackup -D - -Ft -X fetch --checkpoint=fast | gzip \
      | aws s3 cp --only-show-errors - "s3://${aws_s3_bucket.db_backups.bucket}/base/$stamp.tar.gz"
    SCRIPT
    chmod 0755 /usr/local/bin/lsc-wal-archive /usr/local/bin/lsc-base-backup

    cat > /etc/systemd/system/lsc-base-backup.service <<'UNIT'
    [Unit]
    Description=LSC nightly base backup to S3
    After=postgresql.service
    [Service]
    Type=oneshot
    ExecStart=/usr/local/bin/lsc-base-backup
    UNIT
    cat > /etc/systemd/system/lsc-base-backup.timer <<'UNIT'
    [Unit]
    Description=Nightly at 18:30 UTC (01:30 in Vietnam)
    [Timer]
    OnCalendar=*-*-* 18:30:00
    Persistent=true
    [Install]
    WantedBy=timers.target
    UNIT

    systemctl enable --now postgresql
    # The superuser password: made here, set in PostgreSQL, put in Secrets Manager, never written to a file.
    pw=$(openssl rand -base64 30 | tr -d '/+=')
    # printf is a shell builtin: the password is in no process's arguments.
    printf "ALTER ROLE postgres PASSWORD '%s';\n" "$pw" | sudo -u postgres psql -v ON_ERROR_STOP=1 -q
    sudo -u postgres psql -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE lsc"
    jq -n --rawfile p <(printf '%s' "$pw") '{password:$p}' | aws secretsmanager put-secret-value --region ${var.region} \
      --secret-id ${aws_secretsmanager_secret.db_superuser.arn} --secret-string file:///dev/stdin >/dev/null
    unset pw

    systemctl daemon-reload
    systemctl enable --now lsc-base-backup.timer
    /usr/local/bin/lsc-base-backup
  EOT
}

resource "aws_instance" "db" {
  ami                         = data.aws_ssm_parameter.al2023.value
  instance_type               = var.db_instance_type
  subnet_id                   = aws_subnet.public[0].id
  vpc_security_group_ids      = [aws_security_group.data.id, aws_security_group.db_host.id]
  associate_public_ip_address = true # egress only (packages, S3); no inbound rule admits the internet
  iam_instance_profile        = aws_iam_instance_profile.db.name
  user_data                   = local.db_user_data
  user_data_replace_on_change = false
  disable_api_termination     = true

  metadata_options {
    http_tokens = "required"
  }

  root_block_device {
    encrypted   = true
    volume_type = "gp3"
    volume_size = var.db_volume_gb
  }

  # The database lives on this disk: never replace the host because of a newer image or edited user data.
  lifecycle {
    ignore_changes = [ami, user_data]
  }

  # The first boot runs its script once. It downloads packages and writes to S3 and Secrets Manager, so the way out and
  # the rights must exist before the host starts; otherwise it would stay without a database.
  depends_on = [
    aws_route_table_association.public,
    aws_vpc_endpoint.s3,
    aws_vpc_security_group_egress_rule.db_host_all,
    aws_iam_role_policy.db,
  ]

  tags = { Name = "${var.name}-db" }
}

resource "aws_elasticache_subnet_group" "main" {
  name       = var.name
  subnet_ids = aws_subnet.private[*].id
}

# The queues (BullMQ) need every key to stay. With Redis' usual rule (volatile-lru) a full server drops keys that have an
# end, among them the lock of a running job; the worker warns about it at every start (first run, 2027-01-01).
resource "aws_elasticache_parameter_group" "main" {
  name        = "${var.name}-redis7"
  family      = "redis7"
  description = "LSC staging: no key is dropped when the memory is full"

  parameter {
    name  = "maxmemory-policy"
    value = "noeviction"
  }
}

resource "aws_elasticache_replication_group" "main" {
  replication_group_id = var.name
  description          = "LSC staging queues and rate limits"
  engine               = "redis"
  engine_version       = "7.1"
  node_type            = var.redis_node_type
  num_cache_clusters   = 1
  port                 = 6379

  parameter_group_name = aws_elasticache_parameter_group.main.name
  apply_immediately    = true # staging: no maintenance window to wait for

  subnet_group_name  = aws_elasticache_subnet_group.main.name
  security_group_ids = [aws_security_group.data.id]

  at_rest_encryption_enabled = true
  transit_encryption_enabled = true
  automatic_failover_enabled = false

  snapshot_retention_limit = 1
}
