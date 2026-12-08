# The whole shop in one image: the API, plus the storefront and staff app it serves (WEB_DIR).
# Build from the repo root. Fly.io builds it on `fly deploy` (docs/DEPLOYMENT.md, "Fly.io").
# New migrations are applied before each release by fly.toml's release_command.

# 1. Build the two web apps (glibc image: Vite's native helpers are happiest there).
FROM node:24-slim AS web
RUN npm install -g pnpm@11.9.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/storefront/package.json apps/storefront/
COPY apps/admin/package.json apps/admin/
RUN pnpm install --frozen-lockfile --filter @retail/storefront --filter @retail/admin
COPY apps/storefront apps/storefront
COPY apps/admin apps/admin
RUN pnpm --filter @retail/storefront build && pnpm --filter @retail/admin build

# 2. The API, with the built apps beside it.
FROM node:24-alpine
RUN npm install -g pnpm@11.9.0 && apk add --no-cache su-exec
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --prod --filter @retail/api
COPY apps/api apps/api
COPY --from=web /app/apps/storefront/dist /app/web/store
COPY --from=web /app/apps/admin/dist /app/web/staff
WORKDIR /app/apps/api
ENV NODE_ENV=production PORT=3000 WEB_DIR=/app/web UPLOADS_DIR=/data/uploads
EXPOSE 3000
HEALTHCHECK CMD wget -qO- http://127.0.0.1:3000/health/live || exit 1
# Product photos live on a mounted volume at /data, which arrives owned by root: hand it to the
# unprivileged node user, then run as that user.
ENTRYPOINT ["/bin/sh", "-c", "mkdir -p /data/uploads && chown -R node:node /data && exec su-exec node \"$0\" \"$@\""]
CMD ["node", "src/server.ts"]
