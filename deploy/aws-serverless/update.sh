#!/usr/bin/env bash
# Deploys the latest main again, or sets the web app's address. Run in AWS CloudShell from
# cited/deploy/aws-serverless:
#   bash update.sh                                       rebuild from main, update both functions
#   bash update.sh --origin https://<project>.vercel.app  the web address: bucket CORS, both functions
set -euo pipefail
cd "$(dirname "$0")"
# shellcheck source=lib.sh
source ./lib.sh

if [ "${1:-}" = "--origin" ]; then
  origin="${2:?usage: bash update.sh --origin https://<project>.vercel.app}"
  origin="${origin%/}"
  case "$origin" in
    https://*) ;;
    *) echo "The address must start with https://"; exit 1 ;;
  esac
  say "Web address: ${origin}"
  put_param APP_ORIGIN String "$origin"
  put_bucket_cors
  update_env "$API_FN" api
  update_env "$WORKER_FN" worker
  say "Done: the API accepts requests from ${origin}"
  exit 0
fi

say "Build the API image from ${REPO_URL} (${REF})"
build_and_push
say "Update the functions"
update_code "$WORKER_FN"
update_code "$API_FN"
say "Done"
