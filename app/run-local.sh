#!/usr/bin/env bash
# Runs the app on this computer, without Docker (macOS and Linux). Windows: app\run-local.ps1.
#   ./app/run-local.sh            then open http://localhost:3000 and sign in with ISC
#   ./app/run-local.sh --rebuild  after changing the code
# First run takes 10-15 minutes. Needs Node.js 20+ and Git. The first start asks for the sign-in client;
# every other setting is made on the app's Settings page. Deployments and settings: app/data.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/app"; LOCAL="$APP/.local"; UIDK="$LOCAL/uidk"; SERVER="$UIDK/server"; DATA="$APP/data"
REBUILD=0; [ "${1:-}" = "--rebuild" ] && REBUILD=1
step() { printf '\n\033[36m==> %s\033[0m\n' "$1"; }

for t in node npm git; do command -v "$t" >/dev/null || { echo "$t is not installed"; exit 1; }; done
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ] || { echo "Node.js 20+ needed"; exit 1; }
# Only the sign-in client is needed to start; the first start asks for it and saves it to app/.env.
# Everything else is set up by an admin on the app's Settings page.
[ -f "$APP/.env" ] && { set -a; . "$APP/.env"; set +a; }
if [ -z "${TENANT_URL:-}" ] || [ -z "${CLIENT_ID:-}" ] || [ -z "${CLIENT_SECRET:-}" ]; then
  echo
  echo "First start: the app needs the SailPoint OAuth client you sign in with."
  echo "Create it in SailPoint: Admin > Global > Security Settings > API Management > New,"
  echo "grant type Authorization Code, redirect URL http://localhost:${PORT:-3000}/api/oauth/callback"
  echo "Everything else is set up later on the app's Settings page."
  echo
  while [ -z "${TENANT_URL:-}" ]; do
    read -r -p "SailPoint tenant address for signing in (e.g. https://acme.identitynow.com): " TENANT_URL
    case "$TENANT_URL" in https://*) ;; *) echo "  It must start with https://"; TENANT_URL="";; esac
  done
  while [ -z "${CLIENT_ID:-}" ]; do read -r -p "Sign-in client ID: " CLIENT_ID; done
  while [ -z "${CLIENT_SECRET:-}" ]; do read -r -s -p "Sign-in client secret (hidden as you type): " CLIENT_SECRET; echo; done
  umask 077
  { [ -f "$APP/.env" ] && grep -Ev '^[[:space:]]*(TENANT_URL|CLIENT_ID|CLIENT_SECRET)=' "$APP/.env" || echo "# Sign-in client for the Deployments app. Everything else is set up on the app's Settings page."
    printf 'TENANT_URL=%s\nCLIENT_ID=%s\nCLIENT_SECRET=%s\n' "$TENANT_URL" "$CLIENT_ID" "$CLIENT_SECRET"; } > "$APP/.env.new"
  mv "$APP/.env.new" "$APP/.env"; chmod 600 "$APP/.env"
  export TENANT_URL CLIENT_ID CLIENT_SECRET
  echo "Saved to app/.env."
fi
: "${JWT_SECRET:=$(node -p 'require("crypto").randomBytes(24).toString("hex")')}"
: "${SESSION_SECRET:=$(node -p 'require("crypto").randomBytes(24).toString("hex")')}"
export JWT_SECRET SESSION_SECRET

if [ $REBUILD = 1 ] || [ ! -f "$ROOT/dist/index.js" ]; then
  step 'Building the deployment engine'; (cd "$ROOT" && npm ci --no-audit --no-fund && npm run build)
fi
if [ ! -d "$UIDK" ]; then
  step 'Downloading the UI Development Kit'; mkdir -p "$LOCAL"
  git -c core.autocrlf=false clone https://github.com/sailpoint-oss/ui-development-kit.git "$UIDK"
  (cd "$UIDK" && git checkout -q "$(cat "$APP/UIDK_COMMIT")" && git apply --whitespace=nowarn "$APP/uidk-deployments.patch")
  REBUILD=1
elif [ $REBUILD = 1 ]; then
  step 'Re-applying the Deployments screens'
  (cd "$UIDK" && git checkout -q -- . && git clean -fdq -- projects server/controllers app/deployments && git apply --whitespace=nowarn "$APP/uidk-deployments.patch")
fi
# Other kit components (each brings an add-to-kit.mjs). Resetting the kit above removes them, so they're
# added again after the Deployments patch and before the build: folders in app/kit-addons/, or KIT_ADDONS (":"-separated).
if [ $REBUILD = 1 ]; then
  ADDONS=""
  [ -d "$APP/kit-addons" ] && for d in "$APP"/kit-addons/*/; do [ -d "$d" ] && ADDONS="$ADDONS:${d%/}"; done
  ADDONS="$ADDONS:${KIT_ADDONS:-}"
  IFS=':' read -r -a ADDON_DIRS <<< "$ADDONS"
  for d in "${ADDON_DIRS[@]}"; do
    [ -z "$d" ] && continue
    if [ -f "$d/add-to-kit.mjs" ]; then step "Adding kit component: $(basename "$d")"; (cd "$d" && node add-to-kit.mjs "$UIDK")
    else echo "No add-to-kit.mjs in $d - skipped." >&2; fi
  done
fi
if [ $REBUILD = 1 ] || [ ! -f "$SERVER/public/index.html" ]; then
  # --ignore-scripts skips the desktop app's downloads and native modules (Electron, keytar).
  step 'Installing the kit'; (cd "$UIDK" && npm ci --ignore-scripts --no-audit --no-fund)
  step 'Building the screens'; (cd "$UIDK" && npm run build -- -c web-production)
  step 'Building the kit server'; (cd "$SERVER" && npm ci --no-audit --no-fund && npm run build)
  rm -rf "$SERVER/public" && cp -r "$UIDK/dist" "$SERVER/public"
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

export PORT="${PORT:-3000}" NODE_ENV=production
export WEBSITE_URL="${WEBSITE_URL:-http://localhost:$PORT}" REDIRECT_URI="${REDIRECT_URI:-http://localhost:$PORT/api/oauth/callback}"
export ISCDM_ENGINE_MODULE="$ROOT/dist/index.js" ISCDM_DATA="$DATA" ISCDM_RUNS="$DATA/runs" ISCDM_POLICY="$DATA/policy.json"
step "Starting on http://localhost:$PORT (Ctrl+C to stop)"
echo "Sign-in client redirect URL must be: $REDIRECT_URI"
cd "$SERVER" && exec node dist/web-api.js
