#!/usr/bin/env bash
# Creates Cited's AWS footprint. Run it in AWS CloudShell, which already has the AWS CLI and your
# console sign-in, so nothing is installed on your machine and no access keys are created:
#
#   curl -fsSL https://raw.githubusercontent.com/DushyantDewangan7/cited/main/deploy/aws/setup.sh -o setup.sh
#   less setup.sh        # read it first
#   bash setup.sh
#
# What it creates, all named "cited" (about $15-20 a month; CloudFront stays in its free tier):
#   - encrypted SSM parameters under /cited/ holding the app's secrets
#   - an IAM role letting the server read only /cited/* (plus SSM Session Manager for a shell)
#   - a security group that lets only CloudFront reach the server, on port 80; no SSH port
#   - one EC2 t4g.small (Ubuntu 24.04, arm64, 16 GB gp3) that builds and runs the app from GitHub
#     and redeploys itself every 5 minutes when main changes
#   - one CloudFront distribution: free HTTPS on a *.cloudfront.net address
#   - an AWS Budgets alert at $10 a month (credits excluded, so it reflects real usage)
# Running it again reuses what exists. deploy/aws/teardown.sh removes all of it.
set -euo pipefail

REGION="${REGION:-ap-south-1}"
REPO_URL="${REPO_URL:-https://github.com/DushyantDewangan7/cited.git}"
INSTANCE_TYPE="${INSTANCE_TYPE:-t4g.small}"
DISK_GB="${DISK_GB:-16}"
BUDGET_USD="${BUDGET_USD:-10}"
export AWS_DEFAULT_REGION="$REGION" AWS_PAGER=""
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
say() { printf '\n== %s\n' "$*"; }

# ---------------------------------------------------------------------------------------------
say "1/6 Secrets, encrypted in SSM Parameter Store under /cited/"
has_param() { aws ssm get-parameter --name "/cited/$1" >/dev/null 2>&1; }
put_secret() { aws ssm put-parameter --name "/cited/$1" --type SecureString --value "$2" --overwrite >/dev/null; }
if ! has_param GEMINI_API_KEY || [ "${RESET_KEYS:-0}" = 1 ]; then
  read -rsp "Gemini API key (input hidden): " gemini; echo
  put_secret GEMINI_API_KEY "$gemini"
  read -rp "GLM LiteLLM proxy URL (press Enter to skip GLM): " glm_url
  if [ -n "$glm_url" ]; then
    read -rsp "GLM LiteLLM proxy key (input hidden): " glm_key; echo
    put_secret GLM_PROXY_URL "$glm_url"
    put_secret GLM_PROXY_KEY "$glm_key"
  fi
else
  echo "Keys already stored (set RESET_KEYS=1 to replace them)."
fi
# Database passwords are generated once and never rotated by a re-run (that would lock out the data).
has_param POSTGRES_PASSWORD || put_secret POSTGRES_PASSWORD "$(openssl rand -hex 24)"
has_param APP_DB_PASSWORD || put_secret APP_DB_PASSWORD "$(openssl rand -hex 24)"

# ---------------------------------------------------------------------------------------------
say "2/6 Instance role: read /cited/* and allow SSM Session Manager"
if ! aws iam get-role --role-name cited-ec2 >/dev/null 2>&1; then
  aws iam create-role --role-name cited-ec2 --assume-role-policy-document '{
    "Version": "2012-10-17",
    "Statement": [{ "Effect": "Allow", "Principal": { "Service": "ec2.amazonaws.com" }, "Action": "sts:AssumeRole" }]
  }' >/dev/null
  aws iam attach-role-policy --role-name cited-ec2 \
    --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
fi
aws iam put-role-policy --role-name cited-ec2 --policy-name cited-parameters --policy-document "{
  \"Version\": \"2012-10-17\",
  \"Statement\": [
    { \"Effect\": \"Allow\", \"Action\": [\"ssm:GetParametersByPath\", \"ssm:GetParameter\", \"ssm:GetParameters\"],
      \"Resource\": [\"arn:aws:ssm:${REGION}:${ACCOUNT}:parameter/cited\", \"arn:aws:ssm:${REGION}:${ACCOUNT}:parameter/cited/*\"] },
    { \"Effect\": \"Allow\", \"Action\": \"kms:Decrypt\", \"Resource\": \"*\",
      \"Condition\": { \"StringEquals\": { \"kms:ViaService\": \"ssm.${REGION}.amazonaws.com\" } } }
  ]
}"
if ! aws iam get-instance-profile --instance-profile-name cited-ec2 >/dev/null 2>&1; then
  aws iam create-instance-profile --instance-profile-name cited-ec2 >/dev/null
  aws iam add-role-to-instance-profile --instance-profile-name cited-ec2 --role-name cited-ec2
  echo "Waiting for the new role to propagate..."
  sleep 15
fi

# ---------------------------------------------------------------------------------------------
say "3/6 Security group: port 80 from CloudFront only"
VPC=$(aws ec2 describe-vpcs --filters Name=isDefault,Values=true --query 'Vpcs[0].VpcId' --output text)
SG=$(aws ec2 describe-security-groups --filters Name=group-name,Values=cited-web Name=vpc-id,Values="$VPC" \
  --query 'SecurityGroups[0].GroupId' --output text)
if [ "$SG" = "None" ]; then
  SG=$(aws ec2 create-security-group --group-name cited-web --vpc-id "$VPC" \
    --description "Cited: HTTP from CloudFront only" --query GroupId --output text)
  PREFIX_LIST=$(aws ec2 describe-managed-prefix-lists \
    --filters Name=prefix-list-name,Values=com.amazonaws.global.cloudfront.origin-facing \
    --query 'PrefixLists[0].PrefixListId' --output text)
  aws ec2 authorize-security-group-ingress --group-id "$SG" \
    --ip-permissions "IpProtocol=tcp,FromPort=80,ToPort=80,PrefixListIds=[{PrefixListId=${PREFIX_LIST}}]" >/dev/null
fi

# ---------------------------------------------------------------------------------------------
say "4/6 Server: ${INSTANCE_TYPE}, Ubuntu 24.04 arm64, ${DISK_GB} GB"
INSTANCE=$(aws ec2 describe-instances \
  --filters Name=tag:Name,Values=cited Name=instance-state-name,Values=pending,running,stopping,stopped \
  --query 'Reservations[0].Instances[0].InstanceId' --output text)
if [ "$INSTANCE" = "None" ]; then
  AMI=$(aws ssm get-parameter \
    --name /aws/service/canonical/ubuntu/server/24.04/stable/current/arm64/hvm/ebs-gp3/ami-id \
    --query Parameter.Value --output text)
  cat >/tmp/cited-user-data.sh <<EOF
#!/bin/bash
set -euxo pipefail
apt-get update -y
apt-get install -y git
git clone --depth 1 ${REPO_URL} /opt/cited
bash /opt/cited/deploy/aws/bootstrap.sh
EOF
  INSTANCE=$(aws ec2 run-instances --image-id "$AMI" --instance-type "$INSTANCE_TYPE" \
    --iam-instance-profile Name=cited-ec2 --security-group-ids "$SG" \
    --block-device-mappings "DeviceName=/dev/sda1,Ebs={VolumeSize=${DISK_GB},VolumeType=gp3,DeleteOnTermination=true}" \
    --metadata-options HttpTokens=required,HttpEndpoint=enabled \
    --user-data file:///tmp/cited-user-data.sh \
    --tag-specifications 'ResourceType=instance,Tags=[{Key=Name,Value=cited}]' \
    --query 'Instances[0].InstanceId' --output text)
fi
aws ec2 wait instance-running --instance-ids "$INSTANCE"
ORIGIN_DNS=$(aws ec2 describe-instances --instance-ids "$INSTANCE" \
  --query 'Reservations[0].Instances[0].PublicDnsName' --output text)
echo "Instance ${INSTANCE} at ${ORIGIN_DNS}"

# ---------------------------------------------------------------------------------------------
say "5/6 CloudFront: HTTPS in front of the server"
DIST=$(aws cloudfront list-distributions --query "DistributionList.Items[?Comment=='cited'].Id | [0]" --output text)
if [ "$DIST" = "None" ] || [ -z "$DIST" ]; then
  # Caching disabled and every viewer header, cookie and query string forwarded: this is an app,
  # not a static site. No compression, so the answer stream arrives as it is written.
  cat >/tmp/cited-cloudfront.json <<EOF
{
  "CallerReference": "cited-$(date +%s)",
  "Comment": "cited",
  "Enabled": true,
  "PriceClass": "PriceClass_200",
  "HttpVersion": "http2and3",
  "IsIPV6Enabled": true,
  "Origins": { "Quantity": 1, "Items": [ {
    "Id": "cited-ec2",
    "DomainName": "${ORIGIN_DNS}",
    "CustomOriginConfig": {
      "HTTPPort": 80, "HTTPSPort": 443, "OriginProtocolPolicy": "http-only",
      "OriginReadTimeout": 60, "OriginKeepaliveTimeout": 5,
      "OriginSslProtocols": { "Quantity": 1, "Items": ["TLSv1.2"] }
    }
  } ] },
  "DefaultCacheBehavior": {
    "TargetOriginId": "cited-ec2",
    "ViewerProtocolPolicy": "redirect-to-https",
    "AllowedMethods": {
      "Quantity": 7, "Items": ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"],
      "CachedMethods": { "Quantity": 2, "Items": ["GET", "HEAD"] }
    },
    "CachePolicyId": "4135ea2d-6df8-44a3-9df3-4b5a84be39ad",
    "OriginRequestPolicyId": "216adef6-5c7f-47e4-b989-5492eafa07d3",
    "Compress": false
  }
}
EOF
  DIST=$(aws cloudfront create-distribution --distribution-config file:///tmp/cited-cloudfront.json \
    --query 'Distribution.Id' --output text)
fi
DOMAIN=$(aws cloudfront get-distribution --id "$DIST" --query 'Distribution.DomainName' --output text)
aws ssm put-parameter --name /cited/APP_ORIGIN --type String --value "https://${DOMAIN}" --overwrite >/dev/null

# ---------------------------------------------------------------------------------------------
say "6/6 Budget alert: email when spend passes ${BUDGET_USD} USD a month"
if ! aws budgets describe-budget --account-id "$ACCOUNT" --budget-name cited-monthly >/dev/null 2>&1; then
  read -rp "Email for budget alerts: " alert_email
  aws budgets create-budget --account-id "$ACCOUNT" --budget "{
    \"BudgetName\": \"cited-monthly\", \"BudgetType\": \"COST\", \"TimeUnit\": \"MONTHLY\",
    \"BudgetLimit\": { \"Amount\": \"${BUDGET_USD}\", \"Unit\": \"USD\" },
    \"CostTypes\": { \"IncludeCredit\": false, \"IncludeRefund\": false }
  }" --notifications-with-subscribers "[
    { \"Notification\": { \"NotificationType\": \"ACTUAL\", \"ComparisonOperator\": \"GREATER_THAN\", \"Threshold\": 80, \"ThresholdType\": \"PERCENTAGE\" },
      \"Subscribers\": [ { \"SubscriptionType\": \"EMAIL\", \"Address\": \"${alert_email}\" } ] },
    { \"Notification\": { \"NotificationType\": \"FORECASTED\", \"ComparisonOperator\": \"GREATER_THAN\", \"Threshold\": 100, \"ThresholdType\": \"PERCENTAGE\" },
      \"Subscribers\": [ { \"SubscriptionType\": \"EMAIL\", \"Address\": \"${alert_email}\" } ] }
  ]"
fi

say "Done"
cat <<EOF
Cited will be at:   https://${DOMAIN}

The first start takes about 15 minutes: CloudFront deploys while the server installs Docker
and builds the app. After that, every push to main is live within about 5 minutes.

Shell on the server (no SSH needed):  aws ssm start-session --target ${INSTANCE}
Deploy log:                           sudo journalctl -u cited-update -f
Remove everything:                    bash teardown.sh
EOF
