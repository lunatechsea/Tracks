# Every CloudFront request needs a URL signed with the key in SSM
# (generate-cf-signing-key.sh writes it before the first apply). The bucket
# CORS lets the SPA PUT multipart parts with presigned URLs and read each
# part's ETag.

resource "aws_s3_bucket" "media" {
  bucket = "${local.name}-media-${local.account_id}"

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_public_access_block" "media" {
  bucket                  = aws_s3_bucket.media.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "media" {
  bucket = aws_s3_bucket.media.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "media" {
  bucket = aws_s3_bucket.media.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "media" {
  bucket = aws_s3_bucket.media.id

  rule {
    id     = "AbortIncompleteUploads"
    status = "Enabled"
    filter {}
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }

  rule {
    id     = "OriginalsToInfrequentAccess"
    status = "Enabled"
    filter {
      prefix = "originals/"
    }
    transition {
      days          = 30
      storage_class = "STANDARD_IA"
    }
  }
}

resource "aws_s3_bucket_cors_configuration" "media" {
  bucket = aws_s3_bucket.media.id

  cors_rule {
    id              = "MultipartPartUploads"
    allowed_methods = ["PUT"]
    allowed_origins = local.cors_origins
    allowed_headers = ["*"]
    expose_headers  = ["ETag"]
    max_age_seconds = 3000
  }
}

resource "aws_s3_bucket_policy" "media" {
  bucket     = aws_s3_bucket.media.id
  depends_on = [aws_s3_bucket_public_access_block.media]
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        # Refuse plain-HTTP requests, including to presigned URLs.
        Sid       = "DenyInsecureTransport"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource  = [aws_s3_bucket.media.arn, "${aws_s3_bucket.media.arn}/*"]
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
      },
      {
        Sid       = "AllowMediaDistributionRead"
        Effect    = "Allow"
        Principal = { Service = "cloudfront.amazonaws.com" }
        Action    = "s3:GetObject"
        Resource  = "${aws_s3_bucket.media.arn}/*"
        Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.media.arn } }
      },
    ]
  })
}

# -- Processing queue ---------------------------------------------------

resource "aws_sqs_queue" "processing_dlq" {
  name                      = "${local.name}-processing-dlq"
  message_retention_seconds = 1209600 # 14 days
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "processing" {
  name = "${local.name}-processing"
  # At least 6x the processor's 10-minute timeout (AWS guidance for Lambda
  # event sources), so a slow job isn't handed out twice.
  visibility_timeout_seconds = 3600
  message_retention_seconds  = 345600 # 4 days
  sqs_managed_sse_enabled    = true
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.processing_dlq.arn
    maxReceiveCount     = 3
  })
}

resource "aws_sqs_queue_policy" "processing" {
  queue_url = aws_sqs_queue.processing.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "AllowMediaBucketEvents"
      Effect    = "Allow"
      Principal = { Service = "s3.amazonaws.com" }
      Action    = "sqs:SendMessage"
      Resource  = aws_sqs_queue.processing.arn
      Condition = {
        ArnEquals    = { "aws:SourceArn" = aws_s3_bucket.media.arn }
        StringEquals = { "aws:SourceAccount" = local.account_id }
      }
    }]
  })
}

# S3 checks it may send to the queue when the notification is saved.
resource "aws_s3_bucket_notification" "media" {
  bucket     = aws_s3_bucket.media.id
  depends_on = [aws_sqs_queue_policy.processing]

  queue {
    queue_arn     = aws_sqs_queue.processing.arn
    events        = ["s3:ObjectCreated:*"]
    filter_prefix = "originals/"
  }
}

# -- Media CloudFront ---------------------------------------------------

resource "aws_cloudfront_origin_access_control" "media" {
  name                              = "${local.name}-media-oac"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

data "aws_ssm_parameter" "signing_public_key" {
  name = "${local.ssm_prefix}/cloudfront/signing-public-key"
}

resource "aws_cloudfront_public_key" "url_signing" {
  name        = "${local.name}-media-signing-${var.signing_key_version}"
  encoded_key = data.aws_ssm_parameter.signing_public_key.value
  comment     = "Signs Tracks media URLs; private key in SSM."
}

resource "aws_cloudfront_key_group" "url_signing" {
  name    = "${local.name}-media"
  items   = [aws_cloudfront_public_key.url_signing.id]
  comment = "Trusted signers for the Tracks media distribution."
}

# Media objects never change in place. Download (attachment) and stream
# (inline) URLs differ by response-content-disposition, so it's in the key.
resource "aws_cloudfront_cache_policy" "media" {
  name        = "${local.name}-media"
  comment     = "Media objects never change in place; download URLs differ by response-content-disposition."
  default_ttl = 86400
  max_ttl     = 31536000
  min_ttl     = 0

  parameters_in_cache_key_and_forwarded_to_origin {
    enable_accept_encoding_gzip   = false
    enable_accept_encoding_brotli = false
    cookies_config {
      cookie_behavior = "none"
    }
    headers_config {
      header_behavior = "none"
    }
    query_strings_config {
      query_string_behavior = "whitelist"
      query_strings {
        items = ["response-content-disposition"]
      }
    }
  }
}

resource "aws_cloudfront_response_headers_policy" "media_cors" {
  name    = "${local.name}-media-cors"
  comment = "Lets the SPA fetch() previews for the waveform."

  cors_config {
    access_control_allow_credentials = false
    access_control_max_age_sec       = 3000
    origin_override                  = true
    access_control_allow_headers {
      items = ["*"]
    }
    access_control_allow_methods {
      items = ["GET", "HEAD", "OPTIONS"]
    }
    access_control_allow_origins {
      items = local.cors_origins
    }
    access_control_expose_headers {
      items = ["Content-Length", "Content-Range", "Accept-Ranges"]
    }
  }

  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 63072000
      include_subdomains         = true
      override                   = true
    }
    content_type_options {
      override = true
    }
  }
}

resource "aws_cloudfront_distribution" "media" {
  enabled         = true
  http_version    = "http2and3"
  is_ipv6_enabled = true
  comment         = "Tracks ${var.environment} media"
  price_class     = "PriceClass_100"
  aliases         = [local.media_host]

  viewer_certificate {
    acm_certificate_arn      = local.cloudfront_certificate_arn
    minimum_protocol_version = "TLSv1.2_2021"
    ssl_support_method       = "sni-only"
  }

  origin {
    origin_id                = "media-bucket"
    domain_name              = aws_s3_bucket.media.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.media.id
  }

  default_cache_behavior {
    target_origin_id           = "media-bucket"
    viewer_protocol_policy     = "https-only"
    allowed_methods            = ["GET", "HEAD", "OPTIONS"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = false
    cache_policy_id            = aws_cloudfront_cache_policy.media.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.media_cors.id
    trusted_key_groups         = [aws_cloudfront_key_group.url_signing.id]
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }
}

resource "aws_route53_record" "media" {
  for_each = toset(["A", "AAAA"])
  zone_id  = var.hosted_zone_id
  name     = local.media_host
  type     = each.key

  alias {
    name                   = aws_cloudfront_distribution.media.domain_name
    zone_id                = local.cloudfront_zone_id
    evaluate_target_health = false
  }
}
