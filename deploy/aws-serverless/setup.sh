#!/usr/bin/env bash
# Creates Cited's serverless AWS backend. Run it in AWS CloudShell, or on your own machine (Linux,
# macOS, or Git Bash on Windows) with Docker, Python 3 and the AWS CLI v2 signed in through
# `aws login` (your console sign-in; no access keys are created anywhere):
#
#   git clone https://github.com/DushyantDewangan7/cited.git && cd cited/deploy/aws-serverless
#   bash setup.sh                      # asks for each key (input hidden)
#   bash setup.sh --from-env ../../.env  # reads GEMINI_API_KEY, the GLM proxy and NEON_DATABASE_URL
#                                        # (or NEON_CONN)
#                                        # from a .env file, asking only for what it lacks
#   bash setup.sh --reset              # replace stored keys
#
# Region: Sydney (ap-southeast-2) by default, beside the web app on Amplify and the Neon database.
# Set REGION=... to use another.
#
# What it creates, all named "cited" (nothing runs, and almost nothing is billed, while idle):
#   - settings and keys, encrypted in SSM Parameter Store under /cited-sls/
#   - a private S3 bucket for documents (uploads go straight from the browser with one-time links)
#   - an ECR repository with the API image, built here from the GitHub repository
#   - an IAM role for the functions: their logs, the bucket, and starting the worker
#   - two Lambda functions from that image: cited-api (with a public HTTPS address that streams
#     answers, and answers only the web app, which sends a secret) and cited-worker (indexing,
#     started by the API when there is work)
#   - 7-day log retention and an AWS Budgets alert at 5 USD a month (credits excluded)
# No VPC, NAT gateway, load balancer or always-on server. Running it again reuses what exists.
# The database is a Neon project (free tier, sleeps when idle); create it first and have its
# connection string ready. teardown.sh removes everything this creates.
set -euo pipefail
cd "$(dirname "$0")"
# shellcheck source=lib.sh
source ./lib.sh

RESET=0
ENV_FILE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --reset) RESET=1 ;;
    --from-env) ENV_FILE="${2:?usage: bash setup.sh --from-env path/to/.env}"; shift ;;
    *) echo "Unknown option: $1"; exit 1 ;;
  esac
  shift
done
[ -z "$ENV_FILE" ] || [ -f "$ENV_FILE" ] || { echo "No such file: $ENV_FILE"; exit 1; }
BUDGET_USD="${BUDGET_USD:-5}"

# ---------------------------------------------------------------------------------------------
say "1/9 Settings and keys, encrypted in SSM Parameter Store under ${PREFIX}/"
if ! has_param GEMINI_API_KEY || [ "$RESET" = 1 ]; then
  if [ -n "$ENV_FILE" ]; then
    # Read from the file, never shown: the GLM proxy under its own names or the ANTHROPIC_* ones
    # a LiteLLM setup uses.
    gemini=$(env_value "$ENV_FILE" GEMINI_API_KEY)
    glm_url=$(env_value "$ENV_FILE" GLM_PROXY_URL)
    [ -n "$glm_url" ] || glm_url=$(env_value "$ENV_FILE" ANTHROPIC_BASE_URL)
    glm_key=$(env_value "$ENV_FILE" GLM_PROXY_KEY)
    [ -n "$glm_key" ] || glm_key=$(env_value "$ENV_FILE" ANTHROPIC_API_KEY)
    echo "Keys read from ${ENV_FILE}: Gemini $([ -n "$gemini" ] && echo found || echo missing)," \
      "GLM proxy $([ -n "$glm_url" ] && [ -n "$glm_key" ] && echo found || echo "not set (skipped)")."
  else
    read -rsp "Gemini API key (input hidden): " gemini; echo
    read -rp "GLM LiteLLM proxy URL (press Enter to skip GLM): " glm_url
    glm_key=""
    [ -z "$glm_url" ] || { read -rsp "GLM proxy key (input hidden): " glm_key; echo; }
  fi
  [ -n "$gemini" ] || { echo "A Gemini API key is required."; exit 1; }
  put_param GEMINI_API_KEY SecureString "$gemini"
  if [ -n "$glm_url" ] && [ -n "$glm_key" ]; then
    put_param GLM_PROXY_URL SecureString "$glm_url"
    put_param GLM_PROXY_KEY SecureString "$glm_key"
  fi
  unset gemini glm_key
else
  echo "Keys already stored (run with --reset to replace them)."
fi
# The secret the web app's proxy sends: the API's address is public, and answers only it.
if ! has_param PROXY_SECRET || [ "$RESET" = 1 ]; then
  put_param PROXY_SECRET SecureString "$(openssl rand -hex 32)"
fi

if ! has_param MIGRATION_DATABASE_URL || [ "$RESET" = 1 ]; then
  neon=""
  # A .env file may hold it as NEON_DATABASE_URL or NEON_CONN (never the local database's own
  # URLs, which are DATABASE_URL there).
  if [ -n "$ENV_FILE" ]; then
    neon=$(env_value "$ENV_FILE" NEON_DATABASE_URL)
    [ -n "$neon" ] || neon=$(env_value "$ENV_FILE" NEON_CONN)
  fi
  if [ -n "$neon" ]; then
    echo "Neon connection string read from ${ENV_FILE} (not shown)."
  else
    echo "Paste the Neon connection string: Neon console > your project > Connect,"
    echo "with 'Connection pooling' switched off (it starts with postgresql://neondb_owner:...)."
    read -rsp "Neon connection string (input hidden): " neon; echo
  fi
  case "$neon" in
    postgres://* | postgresql://*) ;;
    *) echo "That doesn't look like a Postgres connection string."; exit 1 ;;
  esac
  # The owner's direct connection runs migrations (they take an advisory lock, which a pooled
  # connection can't hold). The app connects as its own role through Neon's pooler: a new
  # role password, generated here and never shown.
  urls=$(NEON="$neon" PASS="$(openssl rand -hex 24)" py - <<'PY'
import os, urllib.parse as u
p = u.urlsplit(os.environ["NEON"])
q = dict(u.parse_qsl(p.query))
q.pop("channel_binding", None)  # node-postgres doesn't read it
q["sslmode"] = "require"
query = u.urlencode(q)
port = f":{p.port}" if p.port else ""
endpoint, _, rest = p.hostname.partition(".")
pooled = endpoint if endpoint.endswith("-pooler") else endpoint + "-pooler"
direct = endpoint.removesuffix("-pooler")
owner = u.urlunsplit((p.scheme, f"{p.username}:{p.password}@{direct}.{rest}{port}", p.path, query, ""))
app = u.urlunsplit((p.scheme, f"app_user:{os.environ['PASS']}@{pooled}.{rest}{port}", p.path, query, ""))
print(owner)
print(app)
PY
)
  put_param MIGRATION_DATABASE_URL SecureString "$(sed -n 1p <<<"$urls" | tr -d '\r')"
  put_param DATABASE_URL SecureString "$(sed -n 2p <<<"$urls" | tr -d '\r')"
  unset neon urls
fi

if ! has_param APP_ORIGIN || [ "$RESET" = 1 ]; then
  read -rp "Web app address, e.g. https://cited.amplify.app (Enter if not deployed yet): " origin
  origin="${origin%/}"
  case "$origin" in
    "") origin="https://example.invalid" ;;
    https://*) ;;
    *) echo "The address must start with https://"; exit 1 ;;
  esac
  put_param APP_ORIGIN String "$origin"
fi

# ---------------------------------------------------------------------------------------------
say "2/9 Private bucket for documents: ${BUCKET}"
if ! aws s3api head-bucket --bucket "$BUCKET" >/dev/null 2>&1; then
  if [ "$REGION" = us-east-1 ]; then
    aws s3api create-bucket --bucket "$BUCKET" >/dev/null
  else
    aws s3api create-bucket --bucket "$BUCKET" \
      --create-bucket-configuration LocationConstraint="$REGION" >/dev/null
  fi
fi
aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-encryption --bucket "$BUCKET" --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
# Uploads that were never registered, and half-finished ones, don't linger.
aws s3api put-bucket-lifecycle-configuration --bucket "$BUCKET" --lifecycle-configuration '{
  "Rules": [
    { "ID": "staged-uploads", "Status": "Enabled", "Filter": { "Prefix": "uploads/" },
      "Expiration": { "Days": 1 } },
    { "ID": "incomplete-multipart", "Status": "Enabled", "Filter": { "Prefix": "" },
      "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 1 } }
  ]
}'
put_bucket_cors

# ---------------------------------------------------------------------------------------------
say "3/9 Image repository: ${ECR_REPO}"
aws ecr describe-repositories --repository-names "$ECR_REPO" >/dev/null 2>&1 \
  || aws ecr create-repository --repository-name "$ECR_REPO" >/dev/null
aws ecr put-lifecycle-policy --repository-name "$ECR_REPO" --lifecycle-policy-text '{
  "rules": [{ "rulePriority": 1, "description": "keep the last 3 images",
    "selection": { "tagStatus": "any", "countType": "imageCountMoreThan", "countNumber": 3 },
    "action": { "type": "expire" } }]
}' >/dev/null

# ---------------------------------------------------------------------------------------------
say "4/9 Build the API image from ${REPO_URL} (${REF}) and migrate the database"
build_and_push

# ---------------------------------------------------------------------------------------------
say "5/9 Function role: logs, the bucket, and starting the worker"
if ! aws iam get-role --role-name "$ROLE" >/dev/null 2>&1; then
  aws iam create-role --role-name "$ROLE" --assume-role-policy-document '{
    "Version": "2012-10-17",
    "Statement": [{ "Effect": "Allow", "Principal": { "Service": "lambda.amazonaws.com" },
      "Action": "sts:AssumeRole" }]
  }' >/dev/null
  aws iam attach-role-policy --role-name "$ROLE" \
    --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
fi
aws iam put-role-policy --role-name "$ROLE" --policy-name cited-access --policy-document "{
  \"Version\": \"2012-10-17\",
  \"Statement\": [
    { \"Effect\": \"Allow\", \"Action\": [\"s3:GetObject\", \"s3:PutObject\", \"s3:DeleteObject\"],
      \"Resource\": \"arn:aws:s3:::${BUCKET}/*\" },
    { \"Effect\": \"Allow\", \"Action\": \"s3:ListBucket\", \"Resource\": \"arn:aws:s3:::${BUCKET}\" },
    { \"Effect\": \"Allow\", \"Action\": \"lambda:InvokeFunction\",
      \"Resource\": \"arn:aws:lambda:${REGION}:${ACCOUNT}:function:${WORKER_FN}\" }
  ]
}"
ROLE_ARN=$(aws iam get-role --role-name "$ROLE" --query Role.Arn --output text)

# ---------------------------------------------------------------------------------------------
say "6/9 Functions: ${WORKER_FN} (indexing) and ${API_FN} (the API)"
create_or_update() {
  local fn="$1" fn_role="$2" memory="$3" timeout="$4" env err
  env=$(lambda_env_file "$fn_role")
  err=$(mktemp)
  if aws lambda get-function --function-name "$fn" >/dev/null 2>&1; then
    update_code "$fn"
    aws lambda update-function-configuration --function-name "$fn" --role "$ROLE_ARN" \
      --memory-size "$memory" --timeout "$timeout" --environment "$(fileurl "$env")" >/dev/null
    aws lambda wait function-updated-v2 --function-name "$fn"
  else
    # A brand-new role takes a little while before Lambda may use it.
    for attempt in 1 2 3 4 5 6 7 8; do
      if aws lambda create-function --function-name "$fn" --package-type Image \
        --code ImageUri="$IMAGE" --image-config "$IMAGE_CONFIG" --role "$ROLE_ARN" \
        --architectures x86_64 --memory-size "$memory" --timeout "$timeout" \
        --environment "$(fileurl "$env")" >/dev/null 2>"$err"; then
        break
      fi
      if ! grep -q "cannot be assumed" "$err" || [ "$attempt" = 8 ]; then
        cat "$err"
        rm -f "$env" "$err"
        exit 1
      fi
      sleep 10
    done
    aws lambda wait function-active-v2 --function-name "$fn"
  fi
  rm -f "$env" "$err"
}
create_or_update "$WORKER_FN" worker 2048 900
create_or_update "$API_FN" api 1024 120

# A ceiling on spend: at most this many copies of each function run at once. A new account's
# quota is often 10 runs in all, which already caps it and leaves nothing to reserve.
quota=$(aws lambda get-account-settings --query AccountLimit.ConcurrentExecutions --output text)
if [ "${quota:-0}" -ge 100 ] 2>/dev/null; then
  aws lambda put-function-concurrency --function-name "$API_FN" \
    --reserved-concurrent-executions 10 >/dev/null
  aws lambda put-function-concurrency --function-name "$WORKER_FN" \
    --reserved-concurrent-executions 2 >/dev/null
  echo "At most 10 API and 2 worker runs at once."
else
  echo "This account runs at most ${quota} functions at once, which caps spend already."
fi

# ---------------------------------------------------------------------------------------------
say "7/9 Public HTTPS address for the API (answers stream through it)"
if ! aws lambda get-function-url-config --function-name "$API_FN" >/dev/null 2>&1; then
  aws lambda create-function-url-config --function-name "$API_FN" \
    --auth-type NONE --invoke-mode RESPONSE_STREAM >/dev/null
fi
# A public URL needs both permissions since October 2025; the second only via the URL.
policy=$(aws lambda get-policy --function-name "$API_FN" --query Policy --output text 2>/dev/null || true)
if ! grep -q '"public-url"' <<<"$policy"; then
  aws lambda add-permission --function-name "$API_FN" --statement-id public-url \
    --action lambda:InvokeFunctionUrl --principal '*' --function-url-auth-type NONE >/dev/null
fi
if ! grep -q '"public-url-invoke"' <<<"$policy"; then
  aws lambda add-permission --function-name "$API_FN" --statement-id public-url-invoke \
    --action lambda:InvokeFunction --principal '*' --invoked-via-function-url >/dev/null
fi
API_URL=$(aws lambda get-function-url-config --function-name "$API_FN" \
  --query FunctionUrl --output text)
API_URL="${API_URL%/}"

# ---------------------------------------------------------------------------------------------
say "8/9 Logs kept for 7 days"
for fn in "$API_FN" "$WORKER_FN"; do
  aws logs create-log-group --log-group-name "/aws/lambda/${fn}" 2>/dev/null || true
  aws logs put-retention-policy --log-group-name "/aws/lambda/${fn}" --retention-in-days 7
done

# ---------------------------------------------------------------------------------------------
say "9/9 Budget alert: email when spend passes ${BUDGET_USD} USD a month"
if ! aws budgets describe-budget --account-id "$ACCOUNT" --budget-name cited-sls >/dev/null 2>&1; then
  read -rp "Email for budget alerts: " alert_email
  # A budget that can't be created mustn't stop the last steps being printed.
  aws budgets create-budget --account-id "$ACCOUNT" --budget "{
    \"BudgetName\": \"cited-sls\", \"BudgetType\": \"COST\", \"TimeUnit\": \"MONTHLY\",
    \"BudgetLimit\": { \"Amount\": \"${BUDGET_USD}\", \"Unit\": \"USD\" },
    \"CostTypes\": { \"IncludeCredit\": false, \"IncludeRefund\": false }
  }" --notifications-with-subscribers "[
    { \"Notification\": { \"NotificationType\": \"ACTUAL\", \"ComparisonOperator\": \"GREATER_THAN\",
        \"Threshold\": 80, \"ThresholdType\": \"PERCENTAGE\" },
      \"Subscribers\": [ { \"SubscriptionType\": \"EMAIL\", \"Address\": \"${alert_email}\" } ] }
  ]" || echo "Couldn't create the budget alert; add one in the Billing console."
fi

say "Done"
cat <<EOF
API address:  ${API_URL}

Next, in the Amplify console (app "cited" > Environment variables, environment production):
  1. API_INTERNAL_URL = ${API_URL}
  2. PROXY_SECRET     = the secret this printed nowhere; to copy it, run
       MSYS_NO_PATHCONV=1 aws ssm get-parameter --region ${REGION} --name ${PREFIX}/PROXY_SECRET --with-decryption --query Parameter.Value --output text
  Then deploy the web app again (Deployments > Create deployment).
  If you didn't give the web address yet:  bash update.sh --origin https://<app>.amplify.app
Later:
  Deploy main again:   bash update.sh
  Remove everything:   bash teardown.sh
EOF
