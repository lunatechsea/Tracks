#!/usr/bin/env bash
# Queue versions that are stuck in `processing` for the processor.
#
# Versions uploaded before the pipeline existed never got an S3 event, and
# a version can also be left behind if its message dead-lettered. This
# sends each one's original key to the processing queue in the same shape
# as an S3 event. The processor skips anything already ready or failed,
# so re-running is safe.
#
# Usage: infra/scripts/requeue-unprocessed.sh <env> [--dry-run]
#
# Env vars:
#   AWS_PROFILE - defaults to the AWS CLI default profile.
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 || ( $# -eq 2 && "$2" != "--dry-run" ) ]]; then
  echo "Usage: $(basename "$0") <env> [--dry-run]" >&2
  exit 64
fi
ENV="$1"
DRY_RUN="${2:-}"
case "$ENV" in
  nonprod|prod) ;;
  *) echo "error: env must be nonprod or prod (got: $ENV)" >&2; exit 64 ;;
esac

: "${AWS_PROFILE:=default}"
export AWS_PROFILE
REGION="us-east-1"
ssm() { aws ssm get-parameter --region "$REGION" --name "$1" --query Parameter.Value --output text; }

TABLE="$(ssm "/tracks/${ENV}/data/table-name")"
BUCKET="$(ssm "/tracks/${ENV}/buckets/media")"
QUEUE_URL="$(ssm "/tracks/${ENV}/media/processing-queue-url")"

KEYS="$(aws dynamodb scan --region "$REGION" --table-name "$TABLE" \
  --filter-expression '#t = :version AND #s = :processing' \
  --expression-attribute-names '{"#t":"type","#s":"status"}' \
  --expression-attribute-values '{":version":{"S":"Version"},":processing":{"S":"processing"}}' \
  --projection-expression s3KeyOriginal \
  --query 'Items[].s3KeyOriginal.S' --output text | tr '\t' '\n' | sed '/^$/d;/^None$/d')"

if [[ -z "$KEYS" ]]; then
  echo "OK: nothing to requeue: no versions are processing"
  exit 0
fi

count=0
while IFS= read -r key; do
  count=$((count + 1))
  if [[ "$DRY_RUN" == "--dry-run" ]]; then
    echo "  would queue ${key}"
    continue
  fi
  body="$(python3 -c '
import json, sys, urllib.parse
bucket, key = sys.argv[1], sys.argv[2]
print(json.dumps({"Records": [{"eventSource": "files:requeue", "s3": {
    "bucket": {"name": bucket}, "object": {"key": urllib.parse.quote_plus(key, safe="/")}}}]}))
' "$BUCKET" "$key")"
  aws sqs send-message --region "$REGION" --queue-url "$QUEUE_URL" --message-body "$body" >/dev/null
  echo "  queued ${key}"
done <<< "$KEYS"

echo "OK: ${count} version(s) $([[ "$DRY_RUN" == "--dry-run" ]] && echo "would be queued" || echo "queued")"
