FROM node:22.19.0-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-noto-core ca-certificates && rm -rf /var/lib/apt/lists/*
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
ENV NEXT_TELEMETRY_DISABLED=1
RUN corepack disable && npm install --global pnpm@12.14.0
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/mobile/package.json apps/mobile/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/auth/package.json packages/auth/package.json
COPY packages/captions/package.json packages/captions/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/media/package.json packages/media/package.json
COPY packages/publishing/package.json packages/publishing/package.json
COPY packages/sources/package.json packages/sources/package.json
RUN --mount=type=cache,id=presspell-pnpm-node22,target=/pnpm/store pnpm --filter '@presspell/web...' --filter '@presspell/worker...' install --frozen-lockfile
COPY . .
RUN node packages/db/node_modules/prisma/build/index.js generate --schema packages/db/prisma/schema.prisma \
    && node apps/web/node_modules/next/dist/bin/next build apps/web
RUN mkdir -p /app/data/media && chown -R node:node /app/data
USER node
EXPOSE 3000
CMD ["node", "apps/web/node_modules/next/dist/bin/next", "start", "apps/web", "--hostname", "0.0.0.0"]
