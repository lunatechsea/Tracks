#!/usr/bin/env bash
# Bundle each Lambda with esbuild into dist/<function>/index.mjs.
#
# `aws cloudformation package` (run by deploy.sh) zips each directory and
# uploads it to the lambda-code bucket, then rewrites the template's Code:
# paths to S3 URIs.
#
# Usage: infra/scripts/build-lambdas.sh
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_ROOT"

# function name -> entry point
declare -a FUNCTIONS=(
  "api:services/api/src/handler.ts"
  "processor:services/processor/src/handler.ts"
)

rm -rf dist
for spec in "${FUNCTIONS[@]}"; do
  name="${spec%%:*}"
  entry="${spec#*:}"
  echo "==> bundling ${name} (${entry})"
  npx esbuild "$entry" \
    --bundle \
    --platform=node \
    --target=node24 \
    --format=esm \
    --minify \
    --sourcemap \
    --legal-comments=none \
    --banner:js="import { createRequire } from 'module'; const require = createRequire(import.meta.url);" \
    --outfile="dist/${name}/index.mjs" \
    --log-level=warning
done

# `aws cloudformation package` names each upload by the zip's hash, and a
# zip records file timestamps. Pin them so an unchanged bundle produces the
# same zip and a re-deploy reports no changes.
find dist -exec touch -t 202001010000 {} +

echo "OK: built $(ls dist | wc -l | tr -d ' ') function(s) into dist/"
