variable "project" {
  description = "Short project name. Prefixes resource names (<project>-<environment>-...) and SSM handles (/<project>/<environment>/...)."
  type        = string
  default     = "tracks"

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,20}$", var.project))
    error_message = "project must be lowercase letters, digits and hyphens, 2-21 characters."
  }
}

variable "environment" {
  description = "Environment name, e.g. prod or nonprod."
  type        = string

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,15}$", var.environment))
    error_message = "environment must be lowercase letters, digits and hyphens, 2-16 characters."
  }
}

variable "aws_region" {
  description = "Region for everything except the CloudFront certificate, which is always in us-east-1."
  type        = string
  default     = "us-east-1"
}

variable "owner" {
  description = "Value of the Owner tag on every resource, e.g. a team or contact address."
  type        = string
}

variable "hosted_zone_id" {
  description = "Route 53 public hosted zone that holds app_host, its subdomains and mail_domain."
  type        = string
}

variable "app_host" {
  description = "Public SPA host, e.g. tracks.example.com. The certificate also covers *.<app_host>."
  type        = string
}

variable "api_host" {
  description = "API custom domain. Defaults to api.<app_host>."
  type        = string
  default     = null
}

variable "media_host" {
  description = "Media CloudFront host. Defaults to media.<app_host>."
  type        = string
  default     = null
}

variable "extra_cors_origins" {
  description = "Origins allowed besides https://<app_host>, e.g. [\"http://localhost:3008\"] for local frontend development."
  type        = list(string)
  default     = []
}

variable "mail_domain" {
  description = "Domain verified in SES for sending invites and mention emails, e.g. example.com."
  type        = string
}

variable "mail_from_domain" {
  description = "Custom MAIL FROM subdomain. Defaults to mail.<mail_domain>."
  type        = string
  default     = null
}

variable "reply_to_address" {
  description = "Monitored inbox that replies to no-reply mail go to."
  type        = string
}

variable "alert_email" {
  description = "Inbox for alarms and budget alerts. Confirm the SNS subscription from it once."
  type        = string
}

variable "monthly_budget_usd" {
  description = "Monthly cost budget for resources tagged Project=<project>, in USD."
  type        = number
  default     = 5

  validation {
    condition     = var.monthly_budget_usd >= 1
    error_message = "monthly_budget_usd must be at least 1."
  }
}

variable "signing_key_version" {
  description = "Suffix of the CloudFront public key name. CloudFront public keys can't be edited: to rotate, run generate-cf-signing-key.sh --force and bump this."
  type        = number
  default     = 1
}

variable "deletion_protection" {
  description = "Turn on deletion protection for the DynamoDB table and the Cognito user pool."
  type        = bool
  default     = true
}
