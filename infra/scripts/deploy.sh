#!/usr/bin/env bash
# Operator-run CloudFormation deploy. There is no hosted CI: this script is the
# deploy pipeline.
#
# Usage: infra/scripts/deploy.sh <env> <stack>
#   <env>   nonprod | prod
#   <stack> 05-certificate | 10-data | 15-email | 20-auth | 30-media | 35-processor | 40-api | 50-frontend | 60-observability
#
# For stacks that ship Lambda code (35-processor, 40-api), it bundles the
# functions with build-lambdas.sh and uploads them (and 35-processor's ffmpeg
# layer) to the 10-data lambda-code bucket with `aws cloudformation package`.
#
# Env vars:
#   AWS_PROFILE - defaults to the AWS CLI default profile.
#
# Dependencies: bash, aws CLI v2, jq.

set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: $(basename "$0") <env> <stack>" >&2
  echo "  <env>:   nonprod | prod" >&2
  echo "  <stack>: 05-certificate | 10-data | 15-email | 20-auth | 30-media | 35-processor | 40-api | 50-frontend | 60-observability" >&2
  exit 64
fi

ENV="$1"
STACK="$2"

case "$ENV" in
  nonprod|prod) ;;
  *) echo "error: env must be nonprod or prod (got: $ENV)" >&2; exit 64 ;;
esac

case "$STACK" in
  05-certificate|10-data|15-email|20-auth|30-media|35-processor|40-api|50-frontend|60-observability) ;;
  *) echo "error: unknown stack: $STACK" >&2; exit 64 ;;
esac

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TEMPLATE="$REPO_ROOT/infra/cfn/${STACK}.yaml"
PARAMS_FILE="$REPO_ROOT/infra/cfn/params/${ENV}/${STACK}.json"
SHARED_TAGS_FILE="$REPO_ROOT/infra/cfn/00-shared-tags.yaml"

[[ -f "$TEMPLATE" ]]         || { echo "error: missing $TEMPLATE" >&2; exit 1; }
[[ -f "$PARAMS_FILE" ]]      || { echo "error: missing $PARAMS_FILE" >&2; exit 1; }
[[ -f "$SHARED_TAGS_FILE" ]] || { echo "error: missing $SHARED_TAGS_FILE" >&2; exit 1; }

# -- shared tags: flat key: value pairs under `tags:` ----------------------
shared_tag_args=()
while IFS=': ' read -r key value; do
  shared_tag_args+=("${key}=${value}")
done < <(awk '
  /^tags:/ { in_tags = 1; next }
  in_tags {
    if (/^[A-Za-z]/) { in_tags = 0; next }
    if (/^[[:space:]]+[A-Za-z]/) { sub(/^[[:space:]]+/, ""); print }
  }
' "$SHARED_TAGS_FILE")

# -- env tags + parameters (null-delimited so multi-line PEMs survive) -----
env_tag_args=()
while IFS= read -r -d '' kv; do
  env_tag_args+=("$kv")
done < <(jq -j '.Tags | to_entries[] | "\(.key)=\(.value)\u0000"' "$PARAMS_FILE")

param_args=()
while IFS= read -r -d '' kv; do
  param_args+=("$kv")
done < <(jq -j '.Parameters | to_entries[] | "\(.key)=\(.value)\u0000"' "$PARAMS_FILE")

if [[ ${#shared_tag_args[@]} -eq 0 ]]; then
  echo "error: no shared tags extracted from $SHARED_TAGS_FILE" >&2; exit 1
fi
if [[ ${#env_tag_args[@]} -eq 0 ]]; then
  echo "error: no env tags in $PARAMS_FILE (.Tags)" >&2; exit 1
fi
if [[ ${#param_args[@]} -eq 0 ]]; then
  echo "error: no parameters in $PARAMS_FILE (.Parameters)" >&2; exit 1
fi

STACK_NAME="tracks-${ENV}-${STACK}"
: "${AWS_PROFILE:=default}"
export AWS_PROFILE
AWS_REGION="us-east-1"

if ! aws sts get-caller-identity --region "$AWS_REGION" >/dev/null 2>&1; then
  echo "error: AWS credentials for profile '${AWS_PROFILE}' are not resolved." >&2
  echo "       Try: aws sso login --profile ${AWS_PROFILE}" >&2
  exit 1
fi

# -- build + package (stacks that ship Lambda code) -------------------------
DEPLOY_TEMPLATE="$TEMPLATE"
if [[ "$STACK" == "35-processor" && ! -f "$REPO_ROOT/build/layers/ffmpeg/VERSION" ]]; then
  echo "error: the ffmpeg layer isn't built. Run infra/scripts/build-ffmpeg-layer.sh first." >&2
  exit 1
fi
if [[ "$STACK" == "35-processor" || "$STACK" == "40-api" ]]; then
  "$REPO_ROOT/infra/scripts/build-lambdas.sh"
  code_bucket="$(aws ssm get-parameter --name "/tracks/${ENV}/buckets/lambda-code" \
      --region "$AWS_REGION" --query Parameter.Value --output text 2>/dev/null || true)"
  if [[ -z "$code_bucket" || "$code_bucket" == "None" ]]; then
    echo "error: /tracks/${ENV}/buckets/lambda-code not found. Deploy 10-data first." >&2
    exit 1
  fi
  DEPLOY_TEMPLATE="$REPO_ROOT/infra/cfn/packaged-${STACK}.yaml"
  echo "==> packaging into s3://${code_bucket}/lambdas/${STACK}/"
  aws cloudformation package \
    --region "$AWS_REGION" \
    --template-file "$TEMPLATE" \
    --s3-bucket "$code_bucket" \
    --s3-prefix "lambdas/${STACK}" \
    --output-template-file "$DEPLOY_TEMPLATE" >/dev/null
fi

echo "==> stack:      $STACK_NAME"
echo "==> template:   $DEPLOY_TEMPLATE"
echo "==> profile:    $AWS_PROFILE"
echo "==> region:     $AWS_REGION"
echo "==> parameters: $(printf '%s\n' "${param_args[@]}" | sed 's/=.*//' | tr '\n' ' ')"
echo "==> tags:       ${shared_tag_args[*]} ${env_tag_args[*]}"
echo

aws cloudformation deploy \
  --region "$AWS_REGION" \
  --stack-name "$STACK_NAME" \
  --template-file "$DEPLOY_TEMPLATE" \
  --no-fail-on-empty-changeset \
  --parameter-overrides "${param_args[@]}" \
  --tags "${shared_tag_args[@]}" "${env_tag_args[@]}" \
  --capabilities CAPABILITY_NAMED_IAM
