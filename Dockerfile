# Staatus production image.
#
# Two targets:
#   app    — Next.js standalone server (needs output: 'standalone' in next.config.ts)
#   worker — pg-boss worker; runs TypeScript via tsx, so it keeps source + devDeps
#
# Debian slim rather than Alpine: bcrypt is a native module and musl has no
# prebuilt binaries, which forces a source build on every image rebuild.
ARG NODE_VERSION=22-bookworm-slim@sha256:43ac6c60b8f89723f746e8a92ce91abd5017e627ce1ddfe4238355d3a30b772c

FROM node:${NODE_VERSION} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:${NODE_VERSION} AS deps-prod
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:${NODE_VERSION} AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# next build must not reach the database; any build-time env stays a placeholder.
RUN npm run build

# ---------- app ----------
FROM node:${NODE_VERSION} AS app
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
RUN groupadd --system --gid 1001 nodejs \
 && useradd --system --uid 1001 --gid nodejs nextjs
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
# Standalone output leaves public assets out.
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
USER nextjs
EXPOSE 3000
CMD ["node", "server.js"]

# ---------- worker ----------
FROM node:${NODE_VERSION} AS worker
WORKDIR /app
ENV NODE_ENV=production
# Prod deps only — tsx is a runtime dependency, so the worker needs no devDeps.
COPY --from=deps-prod /app/node_modules ./node_modules
# Whole source tree: the worker pulls in i18n message JSON and other siblings at
# runtime, so enumerating directories here silently breaks it. .dockerignore
# already keeps node_modules/.next/tests out.
COPY . .
COPY --from=builder /app/public/licenses ./public/licenses
RUN groupadd --system --gid 1001 nodejs \
 && useradd --system --uid 1001 --gid nodejs nextjs \
 && chown -R nextjs:nodejs /app
USER nextjs
CMD ["npm", "run", "worker"]
