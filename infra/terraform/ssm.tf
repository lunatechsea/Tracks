# The same /<project>/<environment>/... String handles the CloudFormation
# stacks publish, so infra/scripts/* and the frontend's build and deploy
# scripts work unchanged. (The scripts hard-code the /tracks prefix, so keep
# project = "tracks" if you use them as they are.)
#
# Not here: /cloudfront/signing-private-key and /cloudfront/signing-public-key,
# which infra/scripts/generate-cf-signing-key.sh writes before the first apply.

locals {
  ssm_handles = {
    "acm/certificate-arn"              = local.cloudfront_certificate_arn
    "data/table-name"                  = aws_dynamodb_table.main.name
    "data/table-arn"                   = aws_dynamodb_table.main.arn
    "buckets/site"                     = aws_s3_bucket.site.id
    "email/identity-arn"               = aws_sesv2_email_identity.main.arn
    "email/domain"                     = var.mail_domain
    "cognito/user-pool-id"             = aws_cognito_user_pool.main.id
    "cognito/user-pool-arn"            = aws_cognito_user_pool.main.arn
    "cognito/app-client-id"            = aws_cognito_user_pool_client.spa.id
    "buckets/media"                    = aws_s3_bucket.media.id
    "buckets/media-arn"                = aws_s3_bucket.media.arn
    "media/upload-origin"              = "https://${aws_s3_bucket.media.bucket_regional_domain_name}"
    "media/host"                       = local.media_host
    "cloudfront/key-pair-id"           = aws_cloudfront_public_key.url_signing.id
    "cloudfront/media-distribution-id" = aws_cloudfront_distribution.media.id
    "media/processing-queue-arn"       = aws_sqs_queue.processing.arn
    "media/processing-queue-url"       = aws_sqs_queue.processing.url
    "media/processing-dlq-arn"         = aws_sqs_queue.processing_dlq.arn
    "lambda/processor-function-name"   = aws_lambda_function.processor.function_name
    "api/base-url"                     = "https://${local.api_host}"
    "api/http-api-id"                  = aws_apigatewayv2_api.main.id
    "lambda/api-function-name"         = aws_lambda_function.api.function_name
    "cloudfront/site-distribution-id"  = aws_cloudfront_distribution.site.id
    "site/host"                        = var.app_host
    "observability/alerts-topic-arn"   = aws_sns_topic.alerts.arn
  }
}

resource "aws_ssm_parameter" "handles" {
  for_each = local.ssm_handles
  name     = "${local.ssm_prefix}/${each.key}"
  type     = "String"
  value    = each.value
}
