# Shared by setup.sh and update.sh. Sourced, not run.
# shellcheck shell=bash

REGION="${REGION:-ap-south-1}"
REPO_URL="${REPO_URL:-https://github.com/DushyantDewangan7/cited.git}"
REF="${REF:-main}"
export AWS_DEFAULT_REGION="$REGION" AWS_REGION="$REGION" AWS_PAGER=""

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

# Stores a parameter. The value goes through a private temp file, never the command line.
put_param() {
  local name="$1" type="$2" value="$3" file
  file=$(mktemp)
  chmod 600 "$file"
  NAME="$PREFIX/$name" TYPE="$type" VALUE="$value" \
    jq -n '{Name: $ENV.NAME, Type: $ENV.TYPE, Value: $ENV.VALUE, Overwrite: true}' >"$file"
  aws ssm put-parameter --cli-input-json "file://$file" >/dev/null
  rm -f "$file"
}

# Writes the Lambda environment for one function (api or worker) to a private temp file and
# prints the file's path. Secrets reach jq through its environment, not its arguments.
lambda_env_file() {
  local fn_role="$1" file
  file=$(mktemp)
  chmod 600 "$file"
  DB="$(param DATABASE_URL)" MIG="$(param MIGRATION_DATABASE_URL)" ORIGIN="$(param APP_ORIGIN)" \
    GEMINI="$(param GEMINI_API_KEY)" GLM_URL="$(param GLM_PROXY_URL)" GLM_KEY="$(param GLM_PROXY_KEY)" \
    BUCKET="$BUCKET" FN_ROLE="$fn_role" WORKER="$WORKER_FN" \
    jq -n '
      {
        NODE_ENV: "production",
        DATABASE_URL: $ENV.DB,
        MIGRATION_DATABASE_URL: $ENV.MIG,
        APP_ORIGIN: $ENV.ORIGIN,
        COOKIE_SECURE: "true",
        TRUST_PROXY: "2",
        GEMINI_API_KEY: $ENV.GEMINI,
        FILE_STORE: "s3",
        S3_BUCKET: $ENV.BUCKET,
        RUN_WORKER: "false",
        FILES_DIR: "/tmp/files",
        PORT: "4000",
        AWS_LWA_PORT: "4000",
        AWS_LWA_READINESS_CHECK_PATH: "/health",
        AWS_LWA_ASYNC_INIT: "true"
      }
      + (if $ENV.GLM_URL != "" then {GLM_PROXY_URL: $ENV.GLM_URL, GLM_PROXY_KEY: $ENV.GLM_KEY} else {} end)
      + (if $ENV.FN_ROLE == "api"
         then {WORKER_FUNCTION: $ENV.WORKER, AWS_LWA_INVOKE_MODE: "response_stream"}
         else {WORKER_MODE: "true", AWS_LWA_PASS_THROUGH_PATH: "/internal/events"} end)
      | {Variables: .}' >"$file"
  echo "$file"
}

# The bucket's CORS: only the web app's origin may post files to it, and only with POST.
put_bucket_cors() {
  local origin file
  origin="$(param APP_ORIGIN)"
  file=$(mktemp)
  ORIGIN="$origin" jq -n '{CORSRules: [{
    AllowedOrigins: [$ENV.ORIGIN],
    AllowedMethods: ["POST"],
    AllowedHeaders: ["*"],
    MaxAgeSeconds: 3000
  }]}' >"$file"
  aws s3api put-bucket-cors --bucket "$BUCKET" --cors-configuration "file://$file"
  rm -f "$file"
}

# Builds the API image from the repository and pushes it; sets IMAGE to its digest URI.
build_and_push() {
  local dir sha
  dir=$(mktemp -d)
  git clone --quiet --depth 1 --branch "$REF" "$REPO_URL" "$dir/src"
  sha=$(git -C "$dir/src" rev-parse --short HEAD)
  echo "Building ${REF} at ${sha} (a few minutes)..."
  aws ecr get-login-password | docker login --username AWS --password-stdin \
    "${ACCOUNT}.dkr.ecr.${REGION}.amazonaws.com" >/dev/null
  docker build --quiet --platform linux/amd64 -f "$dir/src/apps/api/Dockerfile" \
    -t "${ECR_URI}:${sha}" "$dir/src" >/dev/null
  docker push --quiet "${ECR_URI}:${sha}" >/dev/null
  IMAGE="${ECR_URI}@$(aws ecr describe-images --repository-name "$ECR_REPO" \
    --image-ids imageTag="$sha" --query 'imageDetails[0].imageDigest' --output text)"
  # CloudShell's disk is small: drop the build context and the local images.
  rm -rf "$dir"
  docker image rm "${ECR_URI}:${sha}" >/dev/null 2>&1 || true
  docker image prune -f >/dev/null 2>&1 || true
  echo "Pushed ${IMAGE}"
}

# Points a function at IMAGE and waits until the update has finished.
update_code() {
  aws lambda update-function-code --function-name "$1" --image-uri "$IMAGE" >/dev/null
  aws lambda wait function-updated-v2 --function-name "$1"
}

# Rewrites a function's environment from SSM and waits.
update_env() {
  local file
  file=$(lambda_env_file "$2")
  aws lambda update-function-configuration --function-name "$1" \
    --environment "file://$file" >/dev/null
  rm -f "$file"
  aws lambda wait function-updated-v2 --function-name "$1"
}
