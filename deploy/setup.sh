#!/usr/bin/env bash
# One-time server setup (Ubuntu). Run as a sudo-capable user:
#   sudo bash setup.sh [branch]
# Then copy the .env file to /opt/forex/.env and: sudo systemctl start forex-bot
set -euo pipefail
BRANCH="${1:-main}"
REPO="https://github.com/JackShkifati28/Forex_Trading_Strategies.git"
APP=/opt/forex

apt-get update -y
apt-get install -y python3-venv python3-pip git

id forex >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin forex

if [ ! -d "$APP/.git" ]; then
  git clone --branch "$BRANCH" "$REPO" "$APP"
else
  git -C "$APP" fetch origin && git -C "$APP" checkout "$BRANCH" && git -C "$APP" pull --ff-only
fi

python3 -m venv "$APP/.venv"
"$APP/.venv/bin/pip" install --upgrade pip
"$APP/.venv/bin/pip" install requests pandas numpy python-dotenv

mkdir -p "$APP/Logs"
chown -R forex:forex "$APP"
git config --system --add safe.directory "$APP"

cp "$APP/deploy/forex-bot.service" /etc/systemd/system/forex-bot.service
systemctl daemon-reload
systemctl enable forex-bot
echo "Setup done. Put the .env at $APP/.env, then: sudo systemctl restart forex-bot"
