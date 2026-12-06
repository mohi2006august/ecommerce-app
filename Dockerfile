# API image. Build from the repo root: docker build -t retail-api .
# Run migrations before starting new versions: node scripts/migrate.ts (needs MIGRATION_DATABASE_URL).
FROM node:24-alpine
RUN npm install -g pnpm@11.9.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --prod --filter @retail/api
COPY apps/api apps/api
WORKDIR /app/apps/api
ENV NODE_ENV=production PORT=3000
USER node
EXPOSE 3000
HEALTHCHECK CMD wget -qO- http://127.0.0.1:3000/health/live || exit 1
CMD ["node", "src/server.ts"]
