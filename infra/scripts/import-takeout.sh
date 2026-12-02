#!/usr/bin/env bash
# Import an unzipped Boombox Takeout export (or any folder of audio) into a
# Tracks project. See services/importer/src/import.ts.
#
# Usage: infra/scripts/import-takeout.sh <env> <dir> --project <id or name> --as <email> [--into "Folder/Sub"] [--dry-run]
#
# Run with --dry-run first. Needs Node 24+ (runs the TypeScript directly).
#
# Env vars:
#   AWS_PROFILE - defaults to the AWS CLI default profile.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
: "${AWS_PROFILE:=default}"
: "${AWS_REGION:=us-east-1}"
export AWS_PROFILE AWS_REGION
exec node "$REPO_ROOT/services/importer/src/import.ts" "$@"
