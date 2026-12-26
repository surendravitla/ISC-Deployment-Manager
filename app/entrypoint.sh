#!/bin/sh
# No arguments: start the UI Development Kit server (with the deployment engine inside it).
# With arguments: run an iscdm command in /data instead, e.g.
#   docker compose -f app/docker-compose.yml run --rm app plan --bundle bundle.json --run runs/CHG1 ...
set -e

if [ "$#" -gt 0 ]; then
  cd /data
  exec node /app/node_modules/isc-deployment-manager/dist/cli.js "$@"
fi

# Session secrets: made once and kept in the data volume. Sign-ins themselves are kept in memory, so people sign
# in again after a restart.
if [ -z "$JWT_SECRET" ] || [ -z "$SESSION_SECRET" ]; then
  f=/data/.app-secrets
  if [ ! -f "$f" ]; then
    umask 077
    printf 'JWT_SECRET=%s\nSESSION_SECRET=%s\n' "$(head -c 48 /dev/urandom | base64 | tr -d '\n')" "$(head -c 48 /dev/urandom | base64 | tr -d '\n')" > "$f"
  fi
  [ -z "$JWT_SECRET" ] && JWT_SECRET=$(sed -n 's/^JWT_SECRET=//p' "$f") && export JWT_SECRET
  [ -z "$SESSION_SECRET" ] && SESSION_SECRET=$(sed -n 's/^SESSION_SECRET=//p' "$f") && export SESSION_SECRET
fi

exec node dist/web-api.js
