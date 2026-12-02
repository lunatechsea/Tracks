# One certificate covers <app_host> and *.<app_host>, so it serves the SPA
# and media CloudFront distributions. CloudFront needs it in us-east-1. The
# regional API domain needs a certificate in its own region: the same one
# when aws_region is us-east-1, otherwise a second one below.
#
# First apply waits for DNS validation (usually 5-30 minutes).

resource "aws_acm_certificate" "cloudfront" {
  provider                  = aws.us_east_1
  domain_name               = var.app_host
  subject_alternative_names = ["*.${var.app_host}"]
  validation_method         = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_acm_certificate" "api" {
  count                     = local.region == "us-east-1" ? 0 : 1
  domain_name               = var.app_host
  subject_alternative_names = ["*.${var.app_host}"]
  validation_method         = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

# The wildcard validates with the same CNAME as its base name, so one record
# per certificate is enough. allow_overwrite covers the regional certificate
# being given the same record as the CloudFront one.
locals {
  cloudfront_validation = one([
    for o in aws_acm_certificate.cloudfront.domain_validation_options : o if o.domain_name == var.app_host
  ])
  api_validation = [
    for c in aws_acm_certificate.api : one([
      for o in c.domain_validation_options : o if o.domain_name == var.app_host
    ])
  ]
}

resource "aws_route53_record" "cert_validation_cloudfront" {
  zone_id         = var.hosted_zone_id
  name            = local.cloudfront_validation.resource_record_name
  type            = local.cloudfront_validation.resource_record_type
  ttl             = 300
  records         = [local.cloudfront_validation.resource_record_value]
  allow_overwrite = true
}

resource "aws_route53_record" "cert_validation_api" {
  count           = length(aws_acm_certificate.api)
  zone_id         = var.hosted_zone_id
  name            = local.api_validation[count.index].resource_record_name
  type            = local.api_validation[count.index].resource_record_type
  ttl             = 300
  records         = [local.api_validation[count.index].resource_record_value]
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "cloudfront" {
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.cloudfront.arn
  validation_record_fqdns = [aws_route53_record.cert_validation_cloudfront.fqdn]
}

resource "aws_acm_certificate_validation" "api" {
  count                   = length(aws_acm_certificate.api)
  certificate_arn         = aws_acm_certificate.api[0].arn
  validation_record_fqdns = [aws_route53_record.cert_validation_api[0].fqdn]
}

locals {
  cloudfront_certificate_arn = aws_acm_certificate_validation.cloudfront.certificate_arn
  api_certificate_arn = (
    length(aws_acm_certificate_validation.api) > 0
    ? aws_acm_certificate_validation.api[0].certificate_arn
    : aws_acm_certificate_validation.cloudfront.certificate_arn
  )
}
