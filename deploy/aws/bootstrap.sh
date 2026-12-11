#!/usr/bin/env bash
# First boot on the server (run once by the EC2 user data, as root): swap, Docker, the AWS CLI,
# and a timer that keeps the app on the latest main. Logs to /var/log/cited-bootstrap.log.
set -euxo pipefail
exec >>/var/log/cited-bootstrap.log 2>&1

# 2 GB of RAM builds Next.js comfortably only with swap behind it.
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  echo '/swapfile none swap sw 0 0' >>/etc/fstab
fi

command -v docker >/dev/null || curl -fsSL https://get.docker.com | sh
snap wait system seed.loaded
command -v aws >/dev/null || snap install aws-cli --classic

install -m 755 /opt/cited/deploy/aws/update.sh /usr/local/bin/cited-update

cat >/etc/systemd/system/cited-update.service <<'EOF'
[Unit]
Description=Deploy the latest Cited from GitHub
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/cited-update
EOF

cat >/etc/systemd/system/cited-update.timer <<'EOF'
[Unit]
Description=Check GitHub for a new Cited every 5 minutes

[Timer]
OnBootSec=30s
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now cited-update.timer
systemctl start --no-block cited-update.service
