#!/usr/bin/env bash
# Builds Tension and uploads it to a host over SSH.
#
#   deploy/deploy.sh <user@host> <remote document root> [ssh port]
#   DEPLOY_SSH_KEY=~/.ssh/my_key deploy/deploy.sh ...   (a specific key)
#
# Set "site" in site.config.json to the public https address first: the share
# image and canonical link are built from it. Needs ssh, tar and curl (Git Bash
# on Windows has all three). Files are written over what is there; old hashed
# files left behind are never referenced again.
set -euo pipefail
cd "$(dirname "$0")/.."

usage="usage: deploy/deploy.sh <user@host> <remote document root> [ssh port]"
target="${1:?$usage}"
dir="${2:?$usage}"
port="${3:-22}"

site=$(node -p "require('./site.config.json').site || ''")
if [ -z "$site" ]; then
  echo "Set \"site\" in site.config.json to the public address first." >&2
  exit 1
fi

[ -f public/mediapipe/hand_landmarker.task ] || npm run setup:model
npm test
npm run build
cp deploy/.htaccess dist/.htaccess

echo "Uploading dist/ ($(du -sh dist | cut -f1)) to $target:$dir"
key=()
[ -n "${DEPLOY_SSH_KEY:-}" ] && key=(-i "$DEPLOY_SSH_KEY")
tar -C dist -czf - . | ssh ${key[@]+"${key[@]}"} -p "$port" "$target" "mkdir -p '$dir' && tar -xzf - -C '$dir'"

echo "Checking $site"
check() {
  local path="$1" want="${2:-}"
  local head
  head=$(curl -sSI "$site/$path" || true)
  local code
  code=$(printf '%s' "$head" | head -n1 | awk '{print $2}')
  local type
  type=$(printf '%s' "$head" | grep -i '^content-type:' | cut -d' ' -f2- | tr -d '\r')
  if [ "$code" = "200" ] && { [ -z "$want" ] || [[ "$type" == $want* ]]; }; then
    printf '  ok      %s  (%s)\n' "/$path" "$type"
  else
    printf '  FAILED  %s  (%s %s)\n' "/$path" "${code:-no answer}" "$type"
  fi
}
check "" "text/html"
check "site.html" "text/html"
check "og.jpg" "image/jpeg"
check "tension-bridge.js" "application/javascript"
check "mediapipe/hand_landmarker.task"
check "mediapipe/wasm/vision_wasm_internal.wasm" "application/wasm"
