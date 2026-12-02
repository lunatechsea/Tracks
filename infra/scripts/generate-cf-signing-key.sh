#!/usr/bin/env bash
# Create the CloudFront URL-signing key pair for the media distribution.
#
# Writes two SSM parameters:
#   /tracks/<env>/cloudfront/signing-private-key  SecureString - read by the API Lambda
#   /tracks/<env>/cloudfront/signing-public-key   String       - read by 30-media
#
# The private key never touches the repo or a template; it exists only in
# a temp dir (removed on exit) and in SSM.
#
# Usage: infra/scripts/generate-cf-signing-key.sh <env> [--force]
#
# Refuses to overwrite an existing key unless --force. After a forced
# rotation, change the PublicKey resource's name in 30-media (CloudFront
# public keys can't be edited in place) and redeploy 30-media, then 40-api.
#
# Env vars:
#   AWS_PROFILE - defaults to the AWS CLI default profile.
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 || ( $# -eq 2 && "$2" != "--force" ) ]]; then
  echo "Usage: $(basename "$0") <env> [--force]" >&2
  exit 64
fi
ENV="$1"
FORCE="${2:-}"
case "$ENV" in
  nonprod|prod) ;;
  *) echo "error: env must be nonprod or prod (got: $ENV)" >&2; exit 64 ;;
esac

: "${AWS_PROFILE:=default}"
export AWS_PROFILE
REGION="us-east-1"
PRIVATE_NAME="/tracks/${ENV}/cloudfront/signing-private-key"
PUBLIC_NAME="/tracks/${ENV}/cloudfront/signing-public-key"

if aws ssm get-parameter --region "$REGION" --name "$PRIVATE_NAME" >/dev/null 2>&1 && [[ "$FORCE" != "--force" ]]; then
  echo "error: ${PRIVATE_NAME} already exists. Pass --force to rotate it." >&2
  exit 1
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
chmod 700 "$WORK"

echo "==> generating a 2048-bit RSA key pair"
openssl genrsa -out "$WORK/private.pem" 2048 2>/dev/null
openssl rsa -in "$WORK/private.pem" -pubout -out "$WORK/public.pem" 2>/dev/null

overwrite=()
[[ "$FORCE" == "--force" ]] && overwrite=(--overwrite)

echo "==> writing ${PRIVATE_NAME} (SecureString)"
aws ssm put-parameter --region "$REGION" --name "$PRIVATE_NAME" --type SecureString \
  --value "file://$WORK/private.pem" ${overwrite[@]+"${overwrite[@]}"} \
  --description "CloudFront URL-signing private key for the Tracks media distribution." >/dev/null

echo "==> writing ${PUBLIC_NAME} (String)"
aws ssm put-parameter --region "$REGION" --name "$PUBLIC_NAME" --type String \
  --value "file://$WORK/public.pem" ${overwrite[@]+"${overwrite[@]}"} \
  --description "CloudFront URL-signing public key; registered by the 30-media key group." >/dev/null

echo "OK: done. Next: infra/scripts/deploy.sh ${ENV} 30-media, then 40-api."
