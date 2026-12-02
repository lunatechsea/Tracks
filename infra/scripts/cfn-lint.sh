#!/usr/bin/env bash
# Lint every CloudFormation template. Uses cfn-lint from PATH, else from
# the repo's .venv (create it with: python3.12 -m venv .venv &&
# .venv/bin/pip install -r requirements-dev.txt).
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_ROOT"
if command -v cfn-lint >/dev/null 2>&1; then
  CFN_LINT=cfn-lint
elif [[ -x .venv/bin/cfn-lint ]]; then
  CFN_LINT=.venv/bin/cfn-lint
else
  echo "error: cfn-lint not found. Run: python3.12 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt" >&2
  exit 1
fi
# 00-shared-tags.yaml is deploy.sh config, not a template.
"$CFN_LINT" $(ls infra/cfn/*.yaml | grep -v '/00-shared-tags.yaml$' | grep -v '/packaged-')
echo "OK: cfn-lint"
