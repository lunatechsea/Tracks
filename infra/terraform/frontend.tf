# The frontend's own deploy script uploads its Next.js static export and
# invalidates, using the SSM handles in ssm.tf.
#
# CSP connect-src includes the media bucket's S3 endpoint because the browser
# PUTs multipart parts to it with presigned URLs.

resource "aws_cloudfront_origin_access_control" "site" {
  name                              = "${local.name}-site-oac"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

locals {
  # 'unsafe-inline' scripts are needed for Next.js static-export hydration
  # and the theme init script.
  content_security_policy = join(" ", [
    "default-src 'self';",
    "script-src 'self' 'unsafe-inline';",
    "style-src 'self' 'unsafe-inline';",
    "img-src 'self' data: blob:;",
    "font-src 'self' data:;",
    "media-src 'self' blob: https://${local.media_host};",
    "connect-src 'self' https://${local.api_host} https://${local.media_host} https://${aws_s3_bucket.media.bucket_regional_domain_name} https://cognito-idp.${local.region}.amazonaws.com;",
    "worker-src 'self' blob:;",
    "frame-ancestors 'none';",
    "base-uri 'self';",
    "form-action 'self'",
  ])

  # AWS-managed CachingOptimized policy (the same ID in every account).
  caching_optimized_policy_id = "658327ea-f89d-4fab-a63d-7e88639e58f6"
}

resource "aws_cloudfront_response_headers_policy" "site" {
  name    = "${local.name}-site-headers"
  comment = "HSTS, standard security headers and CSP for the Tracks SPA."

  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 63072000
      include_subdomains         = true
      preload                    = true
      override                   = true
    }
    content_type_options {
      override = true
    }
    frame_options {
      frame_option = "DENY"
      override     = true
    }
    referrer_policy {
      referrer_policy = "no-referrer"
      override        = true
    }
    content_security_policy {
      content_security_policy = local.content_security_policy
      override                = true
    }
  }

  custom_headers_config {
    items {
      header   = "Permissions-Policy"
      value    = "geolocation=(), camera=(), microphone=(), interest-cohort=()"
      override = true
    }
  }
}

resource "aws_cloudfront_distribution" "site" {
  enabled             = true
  http_version        = "http2and3"
  is_ipv6_enabled     = true
  comment             = "Tracks ${var.environment} site"
  default_root_object = "index.html"
  price_class         = "PriceClass_100"
  aliases             = [var.app_host]

  viewer_certificate {
    acm_certificate_arn      = local.cloudfront_certificate_arn
    minimum_protocol_version = "TLSv1.2_2021"
    ssl_support_method       = "sni-only"
  }

  origin {
    origin_id                = "s3-origin"
    domain_name              = aws_s3_bucket.site.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.site.id
  }

  default_cache_behavior {
    target_origin_id           = "s3-origin"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD", "OPTIONS"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = local.caching_optimized_policy_id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.site.id
  }

  # S3 returns 403 for missing keys behind OAC; map both to the export's 404.html.
  dynamic "custom_error_response" {
    for_each = [403, 404]
    content {
      error_code            = custom_error_response.value
      response_code         = 404
      response_page_path    = "/404.html"
      error_caching_min_ttl = 60
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }
}

resource "aws_route53_record" "site" {
  for_each = toset(["A", "AAAA"])
  zone_id  = var.hosted_zone_id
  name     = var.app_host
  type     = each.key

  alias {
    name                   = aws_cloudfront_distribution.site.domain_name
    zone_id                = local.cloudfront_zone_id
    evaluate_target_health = false
  }
}
