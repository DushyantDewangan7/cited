#!/usr/bin/env bash
# Deploys the latest main again, or sets the web app's address. Run from cited/deploy/aws-serverless,
# in AWS CloudShell or wherever setup.sh ran:
#   bash update.sh                                    rebuild from main, migrate, update both functions
#   bash update.sh --origin https://<app>.amplify.app  the web address: bucket CORS, both functions
#   bash update.sh --env                              the functions' settings again, from SSM
set -euo pipefail
cd "$(dirname "$0")"
# shellcheck source=lib.sh
source ./lib.sh

if [ "${1:-}" = "--origin" ]; then
  origin="${2:?usage: bash update.sh --origin https://<app>.amplify.app}"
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

if [ "${1:-}" = "--env" ]; then
  say "Settings from SSM"
  update_env "$API_FN" api
  update_env "$WORKER_FN" worker
  say "Done"
  exit 0
fi

say "Build the API image from ${REPO_URL} (${REF}) and migrate the database"
build_and_push
say "Update the functions"
update_code "$WORKER_FN"
update_code "$API_FN"
# Settings too: a new version may read a new one (the proxy secret, for one).
update_env "$API_FN" api
update_env "$WORKER_FN" worker
say "Done"
