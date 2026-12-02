mock_provider "aws" {
  mock_data "aws_caller_identity" { defaults = { account_id = "111122223333" } }
  mock_data "aws_partition" { defaults = { partition = "aws" } }
  mock_data "aws_ssm_parameter" { defaults = { value = "-----BEGIN PUBLIC KEY-----\nMIIB\n-----END PUBLIC KEY-----" } }
}
mock_provider "aws" {
  alias = "us_east_1"
}
variables {
  environment        = "prod"
  owner              = "admin@example.com"
  hosted_zone_id     = "Z0123456789EXAMPLE"
  app_host           = "tracks.example.com"
  extra_cors_origins = ["http://localhost:3008"]
  mail_domain        = "example.com"
  reply_to_address   = "hello@example.com"
  alert_email        = "admin@example.com"
}
run "plan" {
  command = plan
  assert {
    condition     = length(aws_apigatewayv2_route.main) == 29
    error_message = "expected 29 routes"
  }
  assert {
    condition     = contains(keys(aws_apigatewayv2_route.main), "GET /me")
    error_message = "missing GET /me"
  }
  assert {
    condition     = contains(flatten([for f in aws_budgets_budget.monthly.cost_filter : f.values]), "user:Project$tracks")
    error_message = "budget tag filter wrong"
  }
  assert {
    condition     = aws_s3_bucket.media.bucket == "tracks-prod-media-111122223333"
    error_message = "media bucket name wrong"
  }
  assert {
    condition     = length(aws_ssm_parameter.handles) == 25 && length(aws_acm_certificate.api) == 0
    error_message = "ssm/cert count wrong"
  }
  assert {
    condition     = aws_route53_record.mail_from_mx.records == toset(["10 feedback-smtp.us-east-1.amazonses.com"])
    error_message = "mx wrong"
  }
}
run "other_region" {
  command = plan
  variables {
    aws_region = "eu-west-1"
    project    = "demo"
  }
  assert {
    condition     = length(aws_acm_certificate.api) == 1 && aws_lambda_function.api.function_name == "demo-prod-api"
    error_message = "regional cert / naming wrong"
  }
}
