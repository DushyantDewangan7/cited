#!/usr/bin/env bash
# Removes everything setup.sh created, in AWS CloudShell: CloudFront, the server and its disk
# (all uploaded documents and the database with it), the security group, the role, the /cited/
# parameters and the budget. CloudFront must be disabled before it can be deleted, which takes
# several minutes. Afterwards Cited costs nothing.
set -euo pipefail
REGION="${REGION:-ap-south-1}"
export AWS_DEFAULT_REGION="$REGION" AWS_PAGER=""
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
say() { printf '\n== %s\n' "$*"; }

read -rp "This deletes Cited and every document in it, permanently. Type 'delete' to go on: " answer
[ "$answer" = delete ] || { echo "Nothing deleted."; exit 1; }

say "CloudFront"
DIST=$(aws cloudfront list-distributions --query "DistributionList.Items[?Comment=='cited'].Id | [0]" --output text)
if [ "$DIST" != "None" ] && [ -n "$DIST" ]; then
  ETAG=$(aws cloudfront get-distribution-config --id "$DIST" --query ETag --output text)
  aws cloudfront get-distribution-config --id "$DIST" --query DistributionConfig >/tmp/cited-cf.json
  python3 - <<'EOF'
import json
path = "/tmp/cited-cf.json"
config = json.load(open(path))
config["Enabled"] = False
json.dump(config, open(path, "w"))
EOF
  aws cloudfront update-distribution --id "$DIST" --if-match "$ETAG" \
    --distribution-config file:///tmp/cited-cf.json >/dev/null
  echo "Waiting for CloudFront to disable (several minutes)..."
  aws cloudfront wait distribution-deployed --id "$DIST"
  ETAG=$(aws cloudfront get-distribution --id "$DIST" --query ETag --output text)
  aws cloudfront delete-distribution --id "$DIST" --if-match "$ETAG"
fi

say "Server"
IDS=$(aws ec2 describe-instances \
  --filters Name=tag:Name,Values=cited Name=instance-state-name,Values=pending,running,stopping,stopped \
  --query 'Reservations[].Instances[].InstanceId' --output text)
if [ -n "$IDS" ]; then
  aws ec2 terminate-instances --instance-ids $IDS >/dev/null
  aws ec2 wait instance-terminated --instance-ids $IDS
fi

say "Security group"
aws ec2 delete-security-group --group-name cited-web 2>/dev/null || true

say "Role"
aws iam remove-role-from-instance-profile --instance-profile-name cited-ec2 --role-name cited-ec2 2>/dev/null || true
aws iam delete-instance-profile --instance-profile-name cited-ec2 2>/dev/null || true
aws iam delete-role-policy --role-name cited-ec2 --policy-name cited-parameters 2>/dev/null || true
aws iam detach-role-policy --role-name cited-ec2 \
  --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore 2>/dev/null || true
aws iam delete-role --role-name cited-ec2 2>/dev/null || true

say "Parameters and budget"
NAMES=$(aws ssm get-parameters-by-path --path /cited/ --query 'Parameters[].Name' --output text)
[ -n "$NAMES" ] && aws ssm delete-parameters --names $NAMES >/dev/null
aws budgets delete-budget --account-id "$ACCOUNT" --budget-name cited-monthly 2>/dev/null || true

say "Done: nothing named cited remains."
