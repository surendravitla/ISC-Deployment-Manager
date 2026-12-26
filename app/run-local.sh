#!/usr/bin/env bash
# Runs the app on this computer from the source, without Docker (macOS and Linux). Windows: app\run-local.ps1.
#   ./app/run-local.sh            then open http://localhost:3000
#   ./app/run-local.sh --rebuild  after changing or updating the code
# The first run builds the app (a few minutes). Needs Node.js 22 or later. The first start asks for the sign-in
# client; press Return to look around with sample deployments first. Every other setting is made on the app's
# Settings page. Deployments and settings are kept in app/data.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/app"; DATA="$APP/data"
REBUILD=0; [ "${1:-}" = "--rebuild" ] && REBUILD=1
step() { printf '\n\033[36m==> %s\033[0m\n' "$1"; }

for t in node npm; do command -v "$t" >/dev/null || { echo "$t is not installed"; exit 1; }; done
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ] || { echo "Node.js 22 or later is needed"; exit 1; }
[ -f "$APP/.env" ] && { set -a; . "$APP/.env"; set +a; }
export PORT="${PORT:-3000}"
if [ -z "${TENANT_URL:-}" ] || [ -z "${CLIENT_ID:-}" ] || [ -z "${CLIENT_SECRET:-}" ]; then
  echo
  echo "First start: the app needs the SailPoint OAuth client people sign in with."
  echo "Create it in SailPoint: Admin > Global > Security Settings > API Management > New,"
  echo "grant types Authorization Code and Refresh Token, redirect URL http://localhost:$PORT/api/oauth/callback"
  echo "To look around with sample deployments first, press Return."
  echo
  while :; do
    read -r -p "SailPoint tenant address for signing in (e.g. https://acme.identitynow.com): " TENANT_URL
    case "$TENANT_URL" in ''|https://*) break;; *) echo "  It must start with https://";; esac
  done
  if [ -n "$TENANT_URL" ]; then
    while [ -z "${CLIENT_ID:-}" ]; do read -r -p "Sign-in client ID: " CLIENT_ID; done
    while [ -z "${CLIENT_SECRET:-}" ]; do read -r -s -p "Sign-in client secret (hidden as you type): " CLIENT_SECRET; echo; done
    umask 077
    { [ -f "$APP/.env" ] && grep -Ev '^[[:space:]]*(TENANT_URL|CLIENT_ID|CLIENT_SECRET)=' "$APP/.env" || echo "# Sign-in client for ISC Deployment Manager. Everything else is set up on the app's Settings page."
      printf 'TENANT_URL=%s\nCLIENT_ID=%s\nCLIENT_SECRET=%s\n' "$TENANT_URL" "$CLIENT_ID" "$CLIENT_SECRET"; } > "$APP/.env.new"
    mv "$APP/.env.new" "$APP/.env"; chmod 600 "$APP/.env"
    export TENANT_URL CLIENT_ID CLIENT_SECRET
    echo "Saved to app/.env."
  else
    unset TENANT_URL CLIENT_ID CLIENT_SECRET
  fi
fi

if [ $REBUILD = 1 ] || [ ! -f "$ROOT/dist/server/main.js" ]; then
  step 'Building the engine and the server'; (cd "$ROOT" && npm ci --no-audit --no-fund && npm run build)
fi
if [ $REBUILD = 1 ] || [ ! -f "$ROOT/ui/dist/index.html" ]; then
  step 'Building the screens'; (cd "$ROOT" && npm run build:ui)
fi

mkdir -p "$DATA/runs"
if [ ! -f "$DATA/policy.json" ]; then
  cat > "$DATA/policy.json" <<'EOF'
{
  "min_approvals": 1,
  "forbid_self_approval": true,
  "forbid_approver_as_deployer": true,
  "require_ticket": true,
  "roles": { "authors": {}, "approvers": {}, "deployers": {} },
  "app_url": "http://localhost:3000"
}
EOF
  echo "Created app/data/policy.json"
fi

export NODE_ENV=production
# Only this computer can reach it, unless HOST says otherwise.
export HOST="${HOST:-127.0.0.1}"
export WEBSITE_URL="${WEBSITE_URL:-http://localhost:$PORT}" REDIRECT_URI="${REDIRECT_URI:-http://localhost:$PORT/api/oauth/callback}"
export ISCDM_DATA="$DATA" ISCDM_RUNS="$DATA/runs" ISCDM_POLICY="$DATA/policy.json" ISCDM_PUBLIC="$ROOT/ui/dist"
step "Starting on http://localhost:$PORT (Ctrl+C to stop)"
exec node "$ROOT/dist/server/main.js"
