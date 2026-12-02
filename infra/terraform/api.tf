# Build the code first with infra/scripts/build-lambdas.sh (-> dist/api).
#
# Routes come from services/openapi/openapi.json, which is generated from
# services/shared/src/routes.ts and drift-checked by `npm run verify`.

locals {
  openapi = jsondecode(file("${local.repo_root}/services/openapi/openapi.json"))
  route_keys = toset(flatten([
    for path, methods in local.openapi.paths : [
      for method in keys(methods) : "${upper(method)} ${path}"
    ]
  ]))

  # Tighter limits where a request costs more than a read: adding a member
  # can send a Cognito invite, starting an upload presigns up to 320 URLs,
  # and a comment can email up to 10 mentioned members.
  route_throttles = {
    "POST /projects/{projectId}/members"                 = { rate = 1, burst = 5 }
    "POST /projects/{projectId}/files/{fileId}/uploads"  = { rate = 2, burst = 10 }
    "POST /projects/{projectId}/files/{fileId}/comments" = { rate = 2, burst = 10 }
  }

  signing_private_key_param = "${local.ssm_prefix}/cloudfront/signing-private-key"
}

resource "aws_apigatewayv2_api" "main" {
  name                         = "${local.name}-api"
  protocol_type                = "HTTP"
  description                  = "Tracks ${var.environment} API"
  disable_execute_api_endpoint = true

  cors_configuration {
    allow_origins = local.cors_origins
    allow_methods = ["GET", "POST", "PATCH", "DELETE", "OPTIONS"]
    allow_headers = ["authorization", "content-type"]
    max_age       = 600
  }
}

resource "aws_apigatewayv2_authorizer" "jwt" {
  api_id           = aws_apigatewayv2_api.main.id
  name             = "cognito-jwt"
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]

  jwt_configuration {
    audience = [aws_cognito_user_pool_client.spa.id]
    issuer   = "https://${aws_cognito_user_pool.main.endpoint}"
  }
}

resource "aws_cloudwatch_log_group" "api_access" {
  name              = "/aws/apigateway/${local.name}-api"
  retention_in_days = 30
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.main.id
  name        = "$default"
  auto_deploy = true

  default_route_settings {
    throttling_rate_limit  = 20
    throttling_burst_limit = 40
  }

  dynamic "route_settings" {
    for_each = local.route_throttles
    content {
      route_key              = route_settings.key
      throttling_rate_limit  = route_settings.value.rate
      throttling_burst_limit = route_settings.value.burst
    }
  }

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.api_access.arn
    format = jsonencode({
      requestId        = "$context.requestId"
      ip               = "$context.identity.sourceIp"
      requestTime      = "$context.requestTime"
      routeKey         = "$context.routeKey"
      status           = "$context.status"
      latency          = "$context.responseLatency"
      integrationError = "$context.integrationErrorMessage"
      authorizerError  = "$context.authorizer.error"
    })
  }

  # Route-level throttles name their routes, which must exist first.
  depends_on = [aws_apigatewayv2_route.main]
}

# -- API Lambda ---------------------------------------------------------

data "archive_file" "api" {
  type        = "zip"
  source_dir  = "${local.repo_root}/dist/api"
  output_path = "${path.module}/.build/api.zip"
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/lambda/${local.name}-api"
  retention_in_days = 30
}

resource "aws_iam_role" "api" {
  name = "${local.name}-api"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "api" {
  name = "api"
  role = aws_iam_role.api.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.api.arn}:*"
      },
      {
        Effect = "Allow"
        Action = [
          "dynamodb:GetItem",
          "dynamodb:BatchGetItem",
          "dynamodb:Query",
          "dynamodb:PutItem",
          "dynamodb:UpdateItem",
          "dynamodb:DeleteItem",
          "dynamodb:BatchWriteItem", # deleting files and projects
          "dynamodb:ConditionCheckItem",
        ]
        Resource = [aws_dynamodb_table.main.arn, "${aws_dynamodb_table.main.arn}/index/GSI1"]
      },
      {
        # Multipart uploads of originals. PutObject also covers the presigned
        # UploadPart URLs and CompleteMultipartUpload.
        Effect   = "Allow"
        Action   = ["s3:PutObject", "s3:AbortMultipartUpload"]
        Resource = "${aws_s3_bucket.media.arn}/originals/*"
      },
      {
        # Deleting a file or project removes its originals and previews.
        Effect = "Allow"
        Action = "s3:DeleteObject"
        Resource = [
          "${aws_s3_bucket.media.arn}/originals/*",
          "${aws_s3_bucket.media.arn}/previews/*",
        ]
      },
      {
        Effect    = "Allow"
        Action    = "s3:ListBucket"
        Resource  = aws_s3_bucket.media.arn
        Condition = { StringLike = { "s3:prefix" = ["originals/*", "previews/*"] } }
      },
      {
        # Mention emails, from the SES identity only.
        Effect   = "Allow"
        Action   = "ses:SendEmail"
        Resource = aws_sesv2_email_identity.main.arn
      },
      {
        # Adding members by email: look them up, or invite them.
        Effect   = "Allow"
        Action   = ["cognito-idp:AdminGetUser", "cognito-idp:AdminCreateUser"]
        Resource = aws_cognito_user_pool.main.arn
      },
      {
        # The CloudFront URL-signing private key (SecureString, aws/ssm key).
        Effect   = "Allow"
        Action   = "ssm:GetParameter"
        Resource = "arn:${local.partition}:ssm:${local.region}:${local.account_id}:parameter${local.signing_private_key_param}"
      },
    ]
  })
}

resource "aws_lambda_function" "api" {
  function_name    = "${local.name}-api"
  description      = "Tracks API (routes in services/shared/src/routes.ts)."
  runtime          = "nodejs24.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  filename         = data.archive_file.api.output_path
  source_code_hash = data.archive_file.api.output_base64sha256
  memory_size      = 512
  # Completing a multi-GB multipart upload can take several seconds; API
  # Gateway's own limit is 30s.
  timeout = 29
  role    = aws_iam_role.api.arn

  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.api.name
  }

  environment {
    variables = {
      TABLE_NAME           = aws_dynamodb_table.main.name
      MEDIA_BUCKET         = aws_s3_bucket.media.id
      USER_POOL_ID         = aws_cognito_user_pool.main.id
      MAIL_FROM            = local.mail_from
      MAIL_REPLY_TO        = var.reply_to_address
      SITE_HOST            = var.app_host
      MEDIA_HOST           = local.media_host
      CF_KEY_PAIR_ID       = aws_cloudfront_public_key.url_signing.id
      CF_SIGNING_KEY_PARAM = local.signing_private_key_param
      NODE_OPTIONS         = "--enable-source-maps"
    }
  }

  depends_on = [aws_iam_role_policy.api]
}

resource "aws_apigatewayv2_integration" "api" {
  api_id                 = aws_apigatewayv2_api.main.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.api.arn
  payload_format_version = "2.0"
  timeout_milliseconds   = 10000
}

resource "aws_lambda_permission" "api_gateway" {
  function_name = aws_lambda_function.api.function_name
  action        = "lambda:InvokeFunction"
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.main.execution_arn}/*/*"
}

resource "aws_apigatewayv2_route" "main" {
  for_each           = local.route_keys
  api_id             = aws_apigatewayv2_api.main.id
  route_key          = each.key
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.jwt.id
  target             = "integrations/${aws_apigatewayv2_integration.api.id}"
}

# -- Custom domain ------------------------------------------------------

resource "aws_apigatewayv2_domain_name" "api" {
  domain_name = local.api_host

  domain_name_configuration {
    certificate_arn = local.api_certificate_arn
    endpoint_type   = "REGIONAL"
    security_policy = "TLS_1_2"
  }
}

resource "aws_apigatewayv2_api_mapping" "api" {
  api_id      = aws_apigatewayv2_api.main.id
  domain_name = aws_apigatewayv2_domain_name.api.id
  stage       = aws_apigatewayv2_stage.default.id
}

resource "aws_route53_record" "api" {
  for_each = toset(["A", "AAAA"])
  zone_id  = var.hosted_zone_id
  name     = local.api_host
  type     = each.key

  alias {
    name                   = aws_apigatewayv2_domain_name.api.domain_name_configuration[0].target_domain_name
    zone_id                = aws_apigatewayv2_domain_name.api.domain_name_configuration[0].hosted_zone_id
    evaluate_target_health = false
  }
}
