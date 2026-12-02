output "site_url" {
  value = "https://${var.app_host}"
}

output "api_base_url" {
  value = "https://${local.api_host}"
}

output "media_host" {
  value = local.media_host
}

output "user_pool_id" {
  value = aws_cognito_user_pool.main.id
}

output "app_client_id" {
  value = aws_cognito_user_pool_client.spa.id
}

output "site_bucket" {
  value = aws_s3_bucket.site.id
}

output "site_distribution_id" {
  value = aws_cloudfront_distribution.site.id
}

output "alerts_topic_arn" {
  value = aws_sns_topic.alerts.arn
}
