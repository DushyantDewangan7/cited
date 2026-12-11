#!/usr/bin/env bash
# Removes everything setup.sh created: the functions and their address, the role, the image
# repository, the bucket with every document in it, the settings and keys, the logs and the
# budget. The Neon database and the Amplify app are not touched: delete them in their own
# consoles. Run from cited/deploy/aws-serverless, in AWS CloudShell or wherever setup.sh ran.
set -euo pipefail
cd "$(dirname "$0")"
# shellcheck source=lib.sh
source ./lib.sh

echo "This permanently deletes Cited's AWS resources in ${REGION}, including every stored document."
read -rp 'Type "delete cited" to continue: ' answer
[ "$answer" = "delete cited" ] || { echo "Nothing deleted."; exit 1; }

say "Functions"
for fn in "$API_FN" "$WORKER_FN"; do
  aws lambda delete-function --function-name "$fn" 2>/dev/null || true
done

say "Role"
aws iam delete-role-policy --role-name "$ROLE" --policy-name cited-access 2>/dev/null || true
aws iam detach-role-policy --role-name "$ROLE" \
  --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole 2>/dev/null || true
aws iam delete-role --role-name "$ROLE" 2>/dev/null || true

say "Image repository"
aws ecr delete-repository --repository-name "$ECR_REPO" --force >/dev/null 2>&1 || true

say "Bucket and every document in it"
if aws s3api head-bucket --bucket "$BUCKET" >/dev/null 2>&1; then
  aws s3 rm "s3://${BUCKET}" --recursive --quiet || true
  # Versioning is never turned on, but remove any versions and markers in case it was.
  versions=$(aws s3api list-object-versions --bucket "$BUCKET" --output json \
    --query '{Objects: [Versions[].{Key: Key, VersionId: VersionId}, DeleteMarkers[].{Key: Key, VersionId: VersionId}][] }' 2>/dev/null || true)
  count=$(py -c 'import json, sys; print(len((json.load(sys.stdin) or {}).get("Objects") or []))' \
    <<<"${versions:-null}" 2>/dev/null || echo 0)
  if [ "${count:-0}" -gt 0 ] 2>/dev/null; then
    printf '%s' "$versions" >"$WORK/versions.json"
    aws s3api delete-objects --bucket "$BUCKET" --delete "$(fileurl "$WORK/versions.json")" \
      >/dev/null || true
  fi
  aws s3api delete-bucket --bucket "$BUCKET"
fi

say "Settings and keys"
for name in GEMINI_API_KEY GLM_PROXY_URL GLM_PROXY_KEY DATABASE_URL MIGRATION_DATABASE_URL \
  APP_ORIGIN PROXY_SECRET; do
  aws ssm delete-parameter --name "${PREFIX}/${name}" 2>/dev/null || true
done

say "Logs"
for fn in "$API_FN" "$WORKER_FN"; do
  aws logs delete-log-group --log-group-name "/aws/lambda/${fn}" 2>/dev/null || true
done

say "Budget"
aws budgets delete-budget --account-id "$ACCOUNT" --budget-name cited-sls 2>/dev/null || true

say "Done. Delete the Neon project and the Amplify app in their consoles to finish."
