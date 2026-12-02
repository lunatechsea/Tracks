#!/usr/bin/env bash
# Invite one user to Tracks.
#
# Creates the Cognito user and has Cognito email them the invite with a
# temporary password, via the 15-email SES identity. They choose their own
# password on first sign-in. Project membership is separate: an admin adds
# them to a project. To make them an admin, run set-admin.sh.
#
# Usage: infra/scripts/seed-user.sh <env> <email> [display name]
#
# While SES is in the sandbox, invites only reach verified addresses.
#
# Env vars:
#   AWS_PROFILE - defaults to the AWS CLI default profile.
set -euo pipefail

if [[ $# -lt 2 || $# -gt 3 ]]; then
  echo "Usage: $(basename "$0") <env> <email> [display name]" >&2
  exit 64
fi

ENV="$1"
EMAIL="$(printf '%s' "$2" | tr '[:upper:]' '[:lower:]')"
NAME="${3:-}"

case "$ENV" in
  nonprod|prod) ;;
  *) echo "error: env must be nonprod or prod (got: $ENV)" >&2; exit 64 ;;
esac
if [[ ! "$EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]]; then
  echo "error: not an email address: $EMAIL" >&2
  exit 64
fi

: "${AWS_PROFILE:=default}"
export AWS_PROFILE
REGION="us-east-1"

POOL_ID="$(aws ssm get-parameter --name "/tracks/${ENV}/cognito/user-pool-id" \
  --region "$REGION" --query Parameter.Value --output text)"

attrs=("Name=email,Value=${EMAIL}" "Name=email_verified,Value=true")
[[ -n "$NAME" ]] && attrs+=("Name=name,Value=${NAME}")

echo "==> inviting ${EMAIL} to user pool ${POOL_ID} (${ENV})"
aws cognito-idp admin-create-user \
  --region "$REGION" \
  --user-pool-id "$POOL_ID" \
  --username "$EMAIL" \
  --user-attributes "${attrs[@]}" \
  --desired-delivery-mediums EMAIL \
  --query 'User.{username:Username,status:UserStatus}' \
  --output text

echo "OK: invite sent. They sign in at https://$(aws ssm get-parameter \
  --name "/tracks/${ENV}/site/host" --region "$REGION" \
  --query Parameter.Value --output text)/sign-in"
