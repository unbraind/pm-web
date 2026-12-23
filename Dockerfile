FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS builder
WORKDIR /app

# The held pm-brand release is pinned to a public Git commit at build time.
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && git config --global url."https://github.com/".insteadOf "ssh://git@github.com/"

COPY package.json package-lock.json* ./
# Supply the tracked configuration for this package's normal clone preparation.
COPY .agents/pm/settings.json ./.agents/pm/settings.json
COPY .agents/pm/schema/ ./.agents/pm/schema/
COPY .gitattributes ./
COPY scripts/prepare-merge-driver.ts ./scripts/
RUN git init --quiet && npm ci --no-audit --no-fund

# Copy server source and build
COPY tsconfig.json ./
COPY scripts/build-brand.ts scripts/build-canvas.ts ./scripts/
COPY src/ ./src/
# Copy entire public directory for frontend build
COPY public/ ./public/
# Build both server and frontend
RUN npm run build

FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS runtime
WORKDIR /app

COPY package.json package-lock.json* ./
COPY scripts/prepare-merge-driver.ts ./scripts/
RUN npm ci --omit=dev --no-audit --no-fund

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/public ./public

RUN mkdir -p /app/projects && chown node:node /app/projects

ENV PORT=4000
ENV NODE_ENV=production
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||'4000')+'/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]

USER node

CMD ["node", "dist/server.js"]
