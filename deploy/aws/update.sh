#!/usr/bin/env bash
# Runs on the server every 5 minutes (systemd timer). Pulls main, renders .env from SSM Parameter
# Store, and rebuilds only when the code or the settings changed. Old containers keep serving
# while new images build.
set -euo pipefail
# systemd services get a minimal PATH; the AWS CLI is a snap.
export PATH="$PATH:/snap/bin"
exec 9>/var/lock/cited-update.lock
flock -n 9 || exit 0
cd /opt/cited

TOKEN=$(curl -fsS -X PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 300')
REGION=$(curl -fsS -H "X-aws-ec2-metadata-token: ${TOKEN}" http://169.254.169.254/latest/meta-data/placement/region)

changed=0
git fetch --quiet --depth 1 origin main
if [ "$(git rev-parse HEAD)" != "$(git rev-parse FETCH_HEAD)" ]; then
  git reset --quiet --hard FETCH_HEAD
  install -m 755 deploy/aws/update.sh /usr/local/bin/cited-update
  changed=1
fi

# Every /cited/NAME parameter becomes NAME=value. Secrets never touch the repository.
umask 077
aws ssm get-parameters-by-path --region "$REGION" --path /cited/ --with-decryption \
  --query 'Parameters[].[Name,Value]' --output text |
  awk -F'\t' '{ sub(/^\/cited\//, "", $1); print $1 "=" $2 }' >.env.next
if ! grep -q '^APP_ORIGIN=' .env.next; then
  echo "APP_ORIGIN is not set yet (CloudFront still being created); trying again next run."
  rm -f .env.next
  exit 0
fi
printf 'COOKIE_SECURE=true\nWEB_PORT=80\n' >>.env.next
if ! cmp -s .env.next .env 2>/dev/null; then
  mv .env.next .env
  changed=1
else
  rm -f .env.next
fi

if [ "$changed" = 1 ] || [ -z "$(docker compose ps -q web 2>/dev/null)" ]; then
  echo "Deploying $(git rev-parse --short HEAD)"
  docker compose up -d --build --remove-orphans
  docker image prune -f >/dev/null
fi
