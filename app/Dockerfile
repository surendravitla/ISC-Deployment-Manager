# ISC Deployment Manager app: SailPoint's UI Development Kit (with the Deployments screens) and the
# deployment engine, in one Node.js container. The kit's server runs the engine in-process.
#
#   docker compose -f app/docker-compose.yml build        (from the repo root)
#
# The kit is built from a pinned commit plus app/uidk-deployments.patch (our only change to the kit).

ARG UIDK_REPO=https://github.com/sailpoint-oss/ui-development-kit.git

# ---- Stage 1: the deployment engine (this repo) --------------------------------------------------
FROM node:20-alpine AS engine-builder
WORKDIR /engine
COPY package.json package-lock.json tsconfig.json ./
COPY src ./src
COPY rules ./rules
RUN mkdir -p /out && npm ci && npm run build && npm pack --pack-destination /out

# ---- Stage 2: the kit's Angular front end, with the Deployments screens --------------------------
FROM node:20-alpine AS angular-builder
ARG UIDK_REPO
RUN apk add --no-cache git
WORKDIR /src
COPY app/UIDK_COMMIT app/uidk-deployments.patch /tmp/
RUN git clone "$UIDK_REPO" uidk && cd uidk && git checkout "$(cat /tmp/UIDK_COMMIT)" \
 && git apply /tmp/uidk-deployments.patch
# Other kit components in app/kit-addons/<name>/ (each with add-to-kit.mjs), added after the patch.
COPY app/kit-addons /tmp/kit-addons
RUN for f in /tmp/kit-addons/*/add-to-kit.mjs; do if [ -f "$f" ]; then (cd "$(dirname "$f")" && node add-to-kit.mjs /src/uidk) || exit 1; fi; done
WORKDIR /src/uidk
RUN npm ci && npm run build -- -c web-production

# ---- Stage 3: the kit's web server, with the deployments routes ---------------------------------
FROM node:20-alpine AS server-builder
COPY --from=angular-builder /src/uidk/server /app/server
WORKDIR /app/server
RUN npm ci && npm run build

# ---- Stage 4: runtime ------------------------------------------------------------------------------
FROM node:20-alpine AS runtime
RUN apk add --no-cache tini
WORKDIR /app
COPY --from=angular-builder /src/uidk/server/package*.json ./
COPY --from=engine-builder /out/*.tgz /tmp/engine.tgz
RUN npm ci --omit=dev && npm install --no-save --omit=dev /tmp/engine.tgz && rm /tmp/engine.tgz
COPY --from=server-builder /app/server/dist ./dist
COPY --from=angular-builder /src/uidk/dist ./public
COPY app/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh && mkdir -p /data/runs && chown -R node:node /data

ENV NODE_ENV=production PORT=3000 ISCDM_DATA=/data ISCDM_RUNS=/data/runs ISCDM_POLICY=/data/policy.json
VOLUME ["/data"]
EXPOSE 3000
# The image's built-in "node" user (uid 1000) usually matches your own user on Linux, so files in
# a mounted ./data folder stay editable.
USER node
HEALTHCHECK --interval=30s --timeout=3s --start-period=40s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3000/api/config',r=>process.exit(r.statusCode===200?0:1))"
ENTRYPOINT ["/sbin/tini", "--", "/entrypoint.sh"]
