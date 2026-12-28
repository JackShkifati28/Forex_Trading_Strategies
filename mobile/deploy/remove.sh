#!/usr/bin/env bash
# Takes the app off the machine and leaves the Telegram bot alone. Strategies and history stay in /var/lib/forex-app.
set -euo pipefail
systemctl disable --now forex-app caddy || true
rm -f /etc/systemd/system/forex-app.service; systemctl daemon-reload
rm -rf /opt/forex-app
echo "Removed. To delete the saved data too: sudo rm -rf /var/lib/forex-app"
