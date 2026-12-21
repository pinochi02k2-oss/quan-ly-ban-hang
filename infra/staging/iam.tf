data "aws_iam_policy_document" "ecs_tasks_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

# Execution role of the long-running services: pull images, write logs, read the app secret only.
resource "aws_iam_role" "exec_app" {
  name               = "${var.name}-exec-app"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
}

resource "aws_iam_role_policy_attachment" "exec_app_base" {
  role       = aws_iam_role.exec_app.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "exec_app_secret" {
  role = aws_iam_role.exec_app.id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = [aws_secretsmanager_secret.app.arn] }]
  })
}

# Execution role of one-off tasks (migrations, role provisioning, preflights): also reads the admin secret.
resource "aws_iam_role" "exec_oneoff" {
  name               = "${var.name}-exec-oneoff"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
}

resource "aws_iam_role_policy_attachment" "exec_oneoff_base" {
  role       = aws_iam_role.exec_oneoff.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "exec_oneoff_secrets" {
  role = aws_iam_role.exec_oneoff.id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = [aws_secretsmanager_secret.app.arn, aws_secretsmanager_secret.admin.arn] }]
  })
}

# The owner's password of the first shop: read only when the `bootstrap` task definition starts (it alone names it).
resource "aws_iam_role_policy" "exec_oneoff_bootstrap_owner" {
  role = aws_iam_role.exec_oneoff.id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = [aws_secretsmanager_secret.bootstrap_owner.arn] }]
  })
}

# Task role: the application calls no AWS API today, so it gets no permission. ECS Exec is not enabled.
resource "aws_iam_role" "task" {
  name               = "${var.name}-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
}
