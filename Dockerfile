# Nexora application image (self-hosted). Contains no secrets; all configuration arrives at run time.
# Build: docker build -t nexora:local .      Run and migrate: see docs/client-deployment.md
FROM node:22-slim
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
RUN chown node:node /app
USER node
COPY --chown=node:node package.json package-lock.json ./
# Dev dependencies stay: `npm run db:migrate` (drizzle-kit) and the grants script run from this same image.
RUN npm ci --include=dev
COPY --chown=node:node . .
RUN npm run build
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# scripts/serve.mjs starts the same Next.js app and drains requests on SIGTERM (bounded by SHUTDOWN_TIMEOUT_MS); `next start` also drains but has no upper bound, exits 143 and never closes the database pool.
CMD ["node", "scripts/serve.mjs"]
