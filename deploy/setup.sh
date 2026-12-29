#!/usr/bin/env bash
# Puts the app on an Ubuntu 24.04 machine that may already run the Telegram bot, without touching the bot:
#   sudo bash setup.sh app.example.com
# The name must already point at this machine, with ports 80 and 443 open. Run it again to update.
set -euo pipefail
NAME="${1:?Give the address the app will have, such as app.example.com}"
[[ "$NAME" =~ ^[a-z0-9.-]+$ ]] || { echo "That is not a host name: $NAME" >&2; exit 1; }
REPO="${REPO:-https://github.com/JackShkifati28/Forex_Trading_Strategies.git}" BRANCH="${BRANCH:-app-build}" BOT_ENV="${BOT_ENV:-/opt/forex/.env}"
APP=/opt/forex-app NODE=v24.24.0 SUM=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17

# Adds what is missing, upgrades nothing, and keeps Ubuntu from restarting other services such as the bot.
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
apt-get update -qq
apt-get install -y -qq --no-upgrade --no-install-recommends git curl xz-utils caddy

if [ "$("$APP/node/bin/node" --version 2>/dev/null)" != "$NODE" ]; then
  T=$(mktemp -d); curl -fsSL "https://nodejs.org/dist/$NODE/node-$NODE-linux-x64.tar.xz" -o "$T/node.tar.xz"
  echo "$SUM  $T/node.tar.xz" | sha256sum -c --quiet
  rm -rf "$APP/node"; mkdir -p "$APP/node"; tar -xJf "$T/node.tar.xz" -C "$APP/node" --strip-components=1; rm -rf "$T"
fi

id forexapp >/dev/null 2>&1 || useradd --system --home-dir "$APP" --shell /usr/sbin/nologin forexapp
if [ -d "$APP/code/.git" ]; then git -C "$APP/code" fetch -q --depth 1 origin "$BRANCH" && git -C "$APP/code" reset -q --hard FETCH_HEAD
else git clone -q --depth 1 --branch "$BRANCH" "$REPO" "$APP/code"; fi
(cd "$APP/code/server" && PATH="$APP/node/bin:$PATH" npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error)

# The app gets its own copy of the two OANDA settings and nothing else from the bot. Nothing is shown on screen.
if [ ! -f "$APP/env" ]; then
  T=$(umask 077; mktemp)
  for K in API_TOKEN ACCOUNT_ID; do
    V=$(sed -n "s/^\(export \)\?$K *= *//p" "$BOT_ENV" | tail -1 | tr -d "\"'\r" | sed 's/ *$//')
    [ -n "$V" ] || { echo "$K is missing from $BOT_ENV" >&2; rm -f "$T"; exit 1; }
    printf '%s=%s\n' "$K" "$V" >> "$T"
  done
  printf 'APP_CODE=%s\n' "$(tr -dc 'a-hjkmnp-z2-9' < /dev/urandom | head -c 20 || true)" >> "$T"
  install -m 600 -o root -g root "$T" "$APP/env"; rm -f "$T"
fi

install -m 644 "$APP/code/deploy/forex-app.service" /etc/systemd/system/forex-app.service
cat > /etc/caddy/Caddyfile <<CADDY
$NAME {
	encode gzip
	reverse_proxy 127.0.0.1:8080
}
CADDY
systemctl daemon-reload
systemctl enable -q forex-app caddy
systemctl restart forex-app
systemctl reload-or-restart caddy
echo "The app is at https://$NAME. See the access code with: sudo grep APP_CODE $APP/env"
