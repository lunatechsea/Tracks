# Build the code and layer first:
#   infra/scripts/build-lambdas.sh       -> dist/processor
#   infra/scripts/build-ffmpeg-layer.sh  -> build/layers/ffmpeg

data "archive_file" "ffmpeg_layer" {
  type        = "zip"
  source_dir  = "${local.repo_root}/build/layers/ffmpeg"
  output_path = "${path.module}/.build/ffmpeg-layer.zip"
}

data "archive_file" "processor" {
  type        = "zip"
  source_dir  = "${local.repo_root}/dist/processor"
  output_path = "${path.module}/.build/processor.zip"
}

resource "aws_lambda_layer_version" "ffmpeg" {
  layer_name               = "${local.name}-ffmpeg"
  description              = "ffmpeg + ffprobe (LGPL, audio-only build) for AL2023 arm64; mounted at /opt/bin."
  compatible_architectures = ["arm64"]
  compatible_runtimes      = ["nodejs24.x"]
  filename                 = data.archive_file.ffmpeg_layer.output_path
  source_code_hash         = data.archive_file.ffmpeg_layer.output_base64sha256
}

resource "aws_cloudwatch_log_group" "processor" {
  name              = "/aws/lambda/${local.name}-processor"
  retention_in_days = 30
}

resource "aws_iam_role" "processor" {
  name = "${local.name}-processor"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "processor" {
  name = "processor"
  role = aws_iam_role.processor.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.processor.arn}:*"
      },
      {
        Effect = "Allow"
        Action = [
          "sqs:ReceiveMessage",
          "sqs:DeleteMessage",
          "sqs:GetQueueAttributes",
          "sqs:ChangeMessageVisibility",
        ]
        Resource = aws_sqs_queue.processing.arn
      },
      {
        Effect   = "Allow"
        Action   = "s3:GetObject"
        Resource = "${aws_s3_bucket.media.arn}/originals/*"
      },
      {
        Effect = "Allow"
        # DeleteObject: a preview for a version deleted mid-job.
        Action   = ["s3:PutObject", "s3:DeleteObject"]
        Resource = "${aws_s3_bucket.media.arn}/previews/*"
      },
      {
        Effect   = "Allow"
        Action   = ["dynamodb:GetItem", "dynamodb:UpdateItem"]
        Resource = aws_dynamodb_table.main.arn
      },
    ]
  })
}

resource "aws_lambda_function" "processor" {
  function_name    = "${local.name}-processor"
  description      = "Transcodes uploaded originals to AAC previews."
  runtime          = "nodejs24.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  filename         = data.archive_file.processor.output_path
  source_code_hash = data.archive_file.processor.output_base64sha256
  layers           = [aws_lambda_layer_version.ffmpeg.arn]
  memory_size      = 2048
  timeout          = 600
  role             = aws_iam_role.processor.arn

  ephemeral_storage {
    size = 10240 # a 5 GiB original plus its preview
  }

  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.processor.name
  }

  environment {
    variables = {
      TABLE_NAME   = aws_dynamodb_table.main.name
      MEDIA_BUCKET = aws_s3_bucket.media.id
      FFMPEG_PATH  = "/opt/bin/ffmpeg"
      FFPROBE_PATH = "/opt/bin/ffprobe"
    }
  }

  depends_on = [aws_iam_role_policy.processor]
}

resource "aws_lambda_event_source_mapping" "processing" {
  function_name           = aws_lambda_function.processor.arn
  event_source_arn        = aws_sqs_queue.processing.arn
  batch_size              = 1
  function_response_types = ["ReportBatchItemFailures"]

  # At most two jobs at once keeps cost and S3 load predictable.
  scaling_config {
    maximum_concurrency = 2
  }
}
