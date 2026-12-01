#!/usr/bin/env bash
# Pull the latest code for the deployed branch and restart: sudo bash /opt/forex/deploy/update.sh
set -euo pipefail
sudo -u forex git -C /opt/forex pull --ff-only
systemctl restart forex-bot
systemctl --no-pager status forex-bot | head -5
