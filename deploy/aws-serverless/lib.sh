# Shared by setup.sh, update.sh and teardown.sh. Sourced, not run.
# Runs in AWS CloudShell, or on your own machine (Linux, macOS, or Git Bash on Windows) with the
# AWS CLI v2 signed in (`aws login`), Docker and Python 3.
# shellcheck shell=bash

# Sydney, next to the web app on Amplify and the Neon database: every query the API makes stays
# in one region.
REGION="${REGION:-ap-southeast-2}"
REPO_URL="${REPO_URL:-https://github.com/DushyantDewangan7/cited.git}"
REF="${REF:-main}"
export AWS_DEFAULT_REGION="$REGION" AWS_REGION="$REGION" AWS_PAGER=""

# Git Bash on Windows rewrites anything starting with "/" (like /cited-sls/... or
# /aws/lambda/...) into a Windows path before a program sees it, arguments and environment
# alike; these programs get the text as written, and paths of local files are converted
# explicitly. The AWS CLI on Windows also ends its lines with \r, which would end up in names.
aws() { (set -o pipefail; MSYS_NO_PATHCONV=1 command aws "$@" | tr -d '\r'); }
docker() { MSYS_NO_PATHCONV=1 command docker "$@"; }
PYTHON=$(command -v python3 || command -v python || true)
[ -n "$PYTHON" ] || { echo "Python 3 is needed (python3 or python)."; exit 1; }
py() { MSYS_NO_PATHCONV=1 "$PYTHON" "$@"; }

# A local path as a Windows program needs it (unchanged elsewhere).
winpath() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi
}

# Temp files (some hold keys) live in one private folder, removed however the script ends.
WORK=$(mktemp -d)
chmod 700 "$WORK"
trap 'rm -rf "$WORK"' EXIT

# A file:// argument the AWS CLI can open.
fileurl() { printf 'file://%s' "$(winpath "$1")"; }

ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
PREFIX=/cited-sls
BUCKET="cited-files-${ACCOUNT}-${REGION}"
ECR_REPO=cited-api
ECR_URI="${ACCOUNT}.dkr.ecr.${REGION}.amazonaws.com/${ECR_REPO}"
API_FN=cited-api
WORKER_FN=cited-worker
ROLE=cited-lambda

say() { printf '\n== %s\n' "$*"; }

has_param() { aws ssm get-parameter --name "$PREFIX/$1" >/dev/null 2>&1; }

# A parameter's value, or nothing if it isn't stored. Callers capture it; it is never printed.
param() {
  aws ssm get-parameter --name "$PREFIX/$1" --with-decryption \
    --query Parameter.Value --output text 2>/dev/null || true
}

# One NAME=value from a dotenv file, quotes and trailing comments removed. Printed for capture
# into a variable only.
env_value() {
  FILE="$(winpath "$1")" NAME="$2" py -c '
import os, re
name = os.environ["NAME"]
for line in open(os.environ["FILE"], encoding="utf-8-sig"):
    m = re.match(r"\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$", line)
    if not m or m.group(1) != name:
        continue
    v = m.group(2).strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"\x27":
        v = v[1:-1]
    else:
        v = re.split(r"\s+#", v)[0].strip()
    print(v, end="")
    break'
}

# Stores a parameter. The value goes through a private temp file, never the command line.
put_param() {
  local file="$WORK/param.json"
  NAME="$PREFIX/$1" TYPE="$2" VALUE="$3" py -c '
import json, os
print(json.dumps({"Name": os.environ["NAME"], "Type": os.environ["TYPE"],
                  "Value": os.environ["VALUE"], "Overwrite": True}))' >"$file"
  aws ssm put-parameter --cli-input-json "$(fileurl "$file")" >/dev/null
  rm -f "$file"
}

# Writes the Lambda environment for one function (api or worker) to a private temp file and
# prints the file's path. Keys reach Python through its environment, not its arguments. The
# database owner's credentials aren't here: migrations run once per deploy, from this machine.
lambda_env_file() {
  local file="$WORK/env-$1.json"
  DB="$(param DATABASE_URL)" ORIGIN="$(param APP_ORIGIN)" SECRET="$(param PROXY_SECRET)" \
    GEMINI="$(param GEMINI_API_KEY)" GLM_URL="$(param GLM_PROXY_URL)" GLM_KEY="$(param GLM_PROXY_KEY)" \
    BUCKET="$BUCKET" FN_ROLE="$1" WORKER="$WORKER_FN" py -c '
import json, os
e = os.environ
v = {
    "NODE_ENV": "production",
    "DATABASE_URL": e["DB"],
    "APP_ORIGIN": e["ORIGIN"],
    "COOKIE_SECURE": "true",
    "TRUST_PROXY": "2",
    "GEMINI_API_KEY": e["GEMINI"],
    "FILE_STORE": "s3",
    "S3_BUCKET": e["BUCKET"],
    "RUN_WORKER": "false",
    "FILES_DIR": "/tmp/files",
    "PORT": "4000",
    "AWS_LWA_PORT": "4000",
    "AWS_LWA_READINESS_CHECK_PATH": "/health",
    "AWS_LWA_ASYNC_INIT": "true",
}
if e["GLM_URL"]:
    v.update(GLM_PROXY_URL=e["GLM_URL"], GLM_PROXY_KEY=e["GLM_KEY"])
if e["FN_ROLE"] == "api":
    # Only the web app, which sends this secret, gets answers from the public address.
    v.update(WORKER_FUNCTION=e["WORKER"], AWS_LWA_INVOKE_MODE="response_stream",
             PROXY_SECRET=e["SECRET"])
else:
    v.update(WORKER_MODE="true", AWS_LWA_PASS_THROUGH_PATH="/internal/events")
print(json.dumps({"Variables": v}))' >"$file"
  echo "$file"
}

# The bucket's CORS: only the web app's origin may post files to it, and only with POST.
put_bucket_cors() {
  local file="$WORK/cors.json"
  ORIGIN="$(param APP_ORIGIN)" py -c '
import json, os
print(json.dumps({"CORSRules": [{"AllowedOrigins": [os.environ["ORIGIN"]],
                                 "AllowedMethods": ["POST"], "AllowedHeaders": ["*"],
                                 "MaxAgeSeconds": 3000}]}))' >"$file"
  aws s3api put-bucket-cors --bucket "$BUCKET" --cors-configuration "$(fileurl "$file")"
  rm -f "$file"
}

# Builds the API image from the repository, applies its database migrations once with it, and
# pushes it; sets IMAGE to its digest URI. The functions themselves never migrate.
build_and_push() {
  local dir sha tag
  dir="$WORK/src"
  rm -rf "$dir"
  git clone --quiet --depth 1 --branch "$REF" "$REPO_URL" "$dir"
  sha=$(git -C "$dir" rev-parse --short HEAD)
  tag="${ECR_URI}:${sha}"
  echo "Building ${REF} at ${sha} (a few minutes)..."
  docker build --quiet --platform linux/amd64 -f "$(winpath "$dir/apps/api/Dockerfile")" \
    -t "$tag" "$(winpath "$dir")" >/dev/null
  echo "Applying database migrations..."
  MIGRATION_DATABASE_URL="$(param MIGRATION_DATABASE_URL)" DATABASE_URL="$(param DATABASE_URL)" \
    docker run --rm -e MIGRATION_DATABASE_URL -e DATABASE_URL "$tag" node dist/migrate.js
  # Captured first: Docker on Windows reads an empty password from a pipe still being written.
  local password
  password=$(aws ecr get-login-password)
  printf '%s' "$password" | docker login --username AWS --password-stdin \
    "${ACCOUNT}.dkr.ecr.${REGION}.amazonaws.com" >/dev/null
  unset password
  docker push --quiet "$tag" >/dev/null
  IMAGE="${ECR_URI}@$(aws ecr describe-images --repository-name "$ECR_REPO" \
    --image-ids imageTag="$sha" --query 'imageDetails[0].imageDigest' --output text)"
  # CloudShell's disk is small: drop the build context and the local images.
  rm -rf "$dir"
  docker image rm "$tag" >/dev/null 2>&1 || true
  docker image prune -f >/dev/null 2>&1 || true
  echo "Pushed ${IMAGE}"
}

# The functions start the server only; the image's default command would migrate first.
IMAGE_CONFIG='Command=node,dist/index.js'

# Points a function at IMAGE and waits until the update has finished.
update_code() {
  aws lambda update-function-code --function-name "$1" --image-uri "$IMAGE" >/dev/null
  aws lambda wait function-updated-v2 --function-name "$1"
  aws lambda update-function-configuration --function-name "$1" \
    --image-config "$IMAGE_CONFIG" >/dev/null
  aws lambda wait function-updated-v2 --function-name "$1"
}

# Rewrites a function's environment from SSM and waits.
update_env() {
  local file
  file=$(lambda_env_file "$2")
  aws lambda update-function-configuration --function-name "$1" \
    --environment "$(fileurl "$file")" >/dev/null
  rm -f "$file"
  aws lambda wait function-updated-v2 --function-name "$1"
}
