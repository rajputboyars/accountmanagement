# Nexora application images (self-hosted). Contain no secrets; all configuration arrives at run time.
# Two images from one file:
#   runtime (default, the LAST stage): what runs the shop. Production dependencies only, no build tools, no migration tooling.
#   migrate: the same build plus the development dependencies that `npm run db:migrate` (drizzle-kit) and the grants script
#            need. Used only by the one-shot `migrate` service during install and upgrade; it is never a long-running container.
# Build both: docker build --target migrate -t nexora-migrate:local .   and   docker build -t nexora:local .
# The base image is a moving tag on purpose until a release process pins a verified digest (see docs/client-deployment.md).
FROM node:22-slim AS build
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
RUN chown node:node /app
USER node
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --include=dev
COPY --chown=node:node . .
ENV NODE_ENV=production
RUN npm run build

FROM build AS migrate
CMD ["npm", "run", "db:migrate"]

FROM node:22-slim AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
RUN chown node:node /app
USER node
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build --chown=node:node /app/.next ./.next
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/next.config.ts ./next.config.ts
COPY --from=build --chown=node:node /app/src/server ./src/server
COPY --from=build --chown=node:node /app/scripts/serve.mjs /app/scripts/serve.mjs
COPY --from=build --chown=node:node /app/scripts/lib ./scripts/lib
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# scripts/serve.mjs starts the same Next.js app and drains requests on SIGTERM (bounded by SHUTDOWN_TIMEOUT_MS); `next start` also drains but has no upper bound, exits 143 and never closes the database pool.
CMD ["node", "scripts/serve.mjs"]
