# ISC Deployment Manager: the web server, the screens and the deployment engine in one Node.js container.
#
#   docker compose -f app/docker-compose.yml build        (from the repository's folder)

# ---- Build: engine and server, then the screens
FROM node:22-alpine AS build
WORKDIR /src
COPY package.json package-lock.json tsconfig.json tsconfig.server.json ./
RUN npm ci --no-audit --no-fund
COPY src ./src
COPY server ./server
COPY rules ./rules
RUN npm run build
COPY ui/package.json ui/package-lock.json ./ui/
RUN npm --prefix ui ci --no-audit --no-fund
COPY ui ./ui
RUN npm --prefix ui run build

# ---- Runtime
FROM node:22-alpine
RUN apk add --no-cache tini git
WORKDIR /app
COPY package.json package-lock.json LICENSE THIRD-PARTY-NOTICES.md ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
# The release's own version (1.2.0-rc.1 for a pre-release), shown in the app and in problem reports.
ARG VERSION=
RUN if [ -n "$VERSION" ]; then npm pkg set version="$VERSION"; fi
COPY --from=build /src/dist ./dist
COPY --from=build /src/ui/dist ./public
COPY app/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh && mkdir -p /data/runs && chown -R node:node /data

ENV NODE_ENV=production PORT=3000 ISCDM_DATA=/data ISCDM_RUNS=/data/runs ISCDM_POLICY=/data/policy.json
VOLUME ["/data"]
EXPOSE 3000
# The image's built-in "node" user (uid 1000) usually matches your own user on Linux, so files in
# a mounted ./data folder stay editable.
USER node
HEALTHCHECK --interval=30s --timeout=3s --start-period=40s --retries=3 \
  CMD node -e "require('http').get('http://localhost:'+(process.env.PORT||3000)+'/api/config',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"
ENTRYPOINT ["/sbin/tini", "--", "/entrypoint.sh"]
