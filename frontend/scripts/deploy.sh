#!/usr/bin/env bash
#
# Build the frontend and publish it to the 50-frontend stack's site bucket,
# then invalidate CloudFront. Reads everything from the backend's
# /tracks/<env>/* SSM handles, so the backend stacks must be deployed first.
#
# Usage: scripts/deploy.sh [env]   (default: prod)
#
# Env vars:
#   AWS_PROFILE       defaults to the AWS CLI default profile.
#   AWS_REGION        defaults to us-east-1.
#   SKIP_BUILD=1      publish the existing out/ without rebuilding.
#   SKIP_INVALIDATE=1 skip the CloudFront invalidation.
#
set -euo pipefail

ENV="${1:-prod}"
if [[ ! "$ENV" =~ ^[a-z0-9-]+$ ]]; then
  echo "error: env must be lowercase letters, digits and dashes (got: $ENV)" >&2
  exit 64
fi

REGION="${AWS_REGION:-us-east-1}"
LABEL="deploy:${ENV}"
cd "$(dirname "$0")/.."
OUT_DIR="out"

if ! aws sts get-caller-identity --region "$REGION" >/dev/null 2>&1; then
  echo "[${LABEL}] no AWS credentials. For SSO profiles run 'aws sso login' first." >&2
  exit 1
fi

read_ssm() {
  local value
  if ! value=$(aws ssm get-parameter --name "$1" --region "$REGION" \
      --query Parameter.Value --output text); then
    echo "[${LABEL}] could not read SSM parameter $1 (are the tracks-${ENV}-* stacks deployed?)" >&2
    exit 1
  fi
  printf '%s' "$value"
}

echo "[${LABEL}] reading /tracks/${ENV}/* SSM handles..."
BUCKET=$(read_ssm "/tracks/${ENV}/buckets/site")
DIST_ID=$(read_ssm "/tracks/${ENV}/cloudfront/site-distribution-id")

# Next.js inlines NEXT_PUBLIC_* into the static export at build time.
export NEXT_PUBLIC_SITE_HOST NEXT_PUBLIC_API_BASE_URL NEXT_PUBLIC_COGNITO_USER_POOL_ID NEXT_PUBLIC_COGNITO_APP_CLIENT_ID
NEXT_PUBLIC_SITE_HOST=$(read_ssm "/tracks/${ENV}/site/host")
NEXT_PUBLIC_API_BASE_URL=$(read_ssm "/tracks/${ENV}/api/base-url")
NEXT_PUBLIC_COGNITO_USER_POOL_ID=$(read_ssm "/tracks/${ENV}/cognito/user-pool-id")
NEXT_PUBLIC_COGNITO_APP_CLIENT_ID=$(read_ssm "/tracks/${ENV}/cognito/app-client-id")
echo "[${LABEL}] bucket=${BUCKET} distribution=${DIST_ID} api=${NEXT_PUBLIC_API_BASE_URL}"

if [[ "${SKIP_BUILD:-0}" != "1" ]]; then
  echo "[${LABEL}] building..."
  npm run build
fi
if [[ ! -d "$OUT_DIR" ]]; then
  echo "[${LABEL}] missing build output at ${OUT_DIR}" >&2
  exit 1
fi

# Hashed assets get a long immutable cache; HTML a short one so a deploy shows quickly.
echo "[${LABEL}] uploading..."
aws s3 sync "${OUT_DIR}/_next/static/" "s3://${BUCKET}/_next/static/" \
  --region "$REGION" --delete \
  --cache-control 'public, max-age=31536000, immutable'
aws s3 sync "$OUT_DIR" "s3://${BUCKET}/" \
  --region "$REGION" --delete --exclude '_next/static/*' \
  --cache-control 'public, max-age=300, must-revalidate'

# The export writes app/foo/page.tsx as out/foo.html, but CloudFront asks S3
# for the key `foo`. Upload each page a second time under its extensionless
# key, which avoids a per-request CloudFront Function.
while IFS= read -r -d '' f; do
  key="${f#"${OUT_DIR}"/}"
  [[ "$key" == "index.html" ]] && continue
  aws s3 cp "$f" "s3://${BUCKET}/${key%.html}" \
    --region "$REGION" \
    --content-type 'text/html; charset=utf-8' \
    --cache-control 'public, max-age=300, must-revalidate' \
    --only-show-errors
done < <(find "$OUT_DIR" -type f -name '*.html' ! -path '*/_next/*' -print0)

if [[ "${SKIP_INVALIDATE:-0}" != "1" ]]; then
  INV_ID=$(aws cloudfront create-invalidation --distribution-id "$DIST_ID" \
    --paths '/*' --query 'Invalidation.Id' --output text)
  echo "[${LABEL}] invalidation ${INV_ID} created (takes a few minutes)."
fi

echo "[${LABEL}] done."
