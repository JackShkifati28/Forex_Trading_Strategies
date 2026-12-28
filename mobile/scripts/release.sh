#!/usr/bin/env bash
# Builds the web app and pushes what a server needs to the app-build branch, so a small machine never has to build it.
set -euo pipefail
cd "$(dirname "$0")/.."; FROM=$(git rev-parse --short HEAD); [ -z "$(git status --porcelain .)" ] || { echo "Commit your changes first." >&2; exit 1; }
EXPO_OFFLINE=1 EXPO_NO_TELEMETRY=1 npx expo export --platform web --output-dir dist --clear
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
git archive HEAD server shared deploy package.json | tar -x -C "$T"; cp -R dist "$T/dist"
git -C "$T" init -q -b app-build; git -C "$T" config user.name "$(git log -1 --format=%an)"; git -C "$T" config user.email "$(git log -1 --format=%ae)"
git -C "$T" add -A -f; git -C "$T" commit -qm "App build from $FROM${TRAILERS:+

$TRAILERS}"
git -C "$T" push -q --force "$(git remote get-url origin)" app-build
echo "app-build now holds $FROM"
