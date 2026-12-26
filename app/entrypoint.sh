#!/bin/sh
# No arguments: start the web server, with the deployment engine inside it.
# With arguments: run an iscdm command in /data instead, e.g.
#   docker compose -f app/docker-compose.yml run --rm app plan --bundle bundle.json --run runs/CHG1 ...
set -e

if [ "$#" -gt 0 ]; then
  cd /data
  exec node /app/dist/cli.js "$@"
fi
exec node /app/dist/server/main.js
