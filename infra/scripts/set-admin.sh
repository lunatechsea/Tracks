#!/usr/bin/env bash
# Grant or revoke Tracks platform-admin rights.
#
# Adds the user to, or removes them from, the `admins` Cognito user pool
# group. The API reads it from the ID token's `cognito:groups` claim, so the
# change applies once the user's token refreshes: at their next sign-in, or
# within 60 minutes.
#
# Usage: infra/scripts/set-admin.sh <env> <email> [--remove]
#
# Env vars:
#   AWS_PROFILE - defaults to the AWS CLI default profile.
set -euo pipefail

if [[ $# -lt 2 || $# -gt 3 || ( $# -eq 3 && "$3" != "--remove" ) ]]; then
  echo "Usage: $(basename "$0") <env> <email> [--remove]" >&2
  exit 64
fi

ENV="$1"
EMAIL="$(printf '%s' "$2" | tr '[:upper:]' '[:lower:]')"
ACTION="${3:-add}"

case "$ENV" in
  nonprod|prod) ;;
  *) echo "error: env must be nonprod or prod (got: $ENV)" >&2; exit 64 ;;
esac

: "${AWS_PROFILE:=default}"
export AWS_PROFILE
REGION="us-east-1"
GROUP="admins"

POOL_ID="$(aws ssm get-parameter --name "/tracks/${ENV}/cognito/user-pool-id" \
  --region "$REGION" --query Parameter.Value --output text)"

if [[ "$ACTION" == "--remove" ]]; then
  echo "==> removing ${EMAIL} from ${GROUP} in ${POOL_ID} (${ENV})"
  aws cognito-idp admin-remove-user-from-group --region "$REGION" \
    --user-pool-id "$POOL_ID" --username "$EMAIL" --group-name "$GROUP"
else
  echo "==> adding ${EMAIL} to ${GROUP} in ${POOL_ID} (${ENV})"
  aws cognito-idp admin-add-user-to-group --region "$REGION" \
    --user-pool-id "$POOL_ID" --username "$EMAIL" --group-name "$GROUP"
fi

echo "==> ${GROUP} now:"
aws cognito-idp list-users-in-group --region "$REGION" \
  --user-pool-id "$POOL_ID" --group-name "$GROUP" \
  --query "Users[].Attributes[?Name=='email'].Value | []" --output text | tr '\t' '\n' | sed 's/^/    /'
echo "OK: takes effect when ${EMAIL} next signs in (or within 60 minutes)."
