data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}

locals {
  name       = "${var.project}-${var.environment}"
  ssm_prefix = "/${var.project}/${var.environment}"
  account_id = data.aws_caller_identity.current.account_id
  partition  = data.aws_partition.current.partition
  region     = var.aws_region

  api_host         = coalesce(var.api_host, "api.${var.app_host}")
  media_host       = coalesce(var.media_host, "media.${var.app_host}")
  mail_from_domain = coalesce(var.mail_from_domain, "mail.${var.mail_domain}")
  mail_from        = "Tracks <no-reply@${var.mail_domain}>"
  cors_origins     = concat(["https://${var.app_host}"], var.extra_cors_origins)

  # CloudFront's fixed hosted zone ID for alias records (the same in every account).
  cloudfront_zone_id = "Z2FDTNDATAQYW2"

  # Activate Project as a cost allocation tag in Billing so the budget can filter on it.
  tags = {
    Project     = var.project
    Environment = var.environment
    Owner       = var.owner
    ManagedBy   = "terraform"
  }

  repo_root = "${path.module}/../.."
}
