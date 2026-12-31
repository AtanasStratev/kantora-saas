# The images of the server (ADR-0073): `web` (the site and the panel), `worker` and `tools`
# (migrations, roles, panel accounts, the watch). Each holds only its own files and runs as an ordinary user.
FROM node:26-slim AS base
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1

FROM base AS build
RUN npm install --global pnpm@10.34.9
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/db/package.json packages/db/
COPY packages/domain/package.json packages/domain/
RUN NODE_ENV=development pnpm install --frozen-lockfile
COPY . .
RUN NEXT_STANDALONE=1 pnpm --filter @kantora/web build \
  && pnpm --filter @kantora/worker build \
  && pnpm --filter @kantora/worker deploy --prod --legacy /out/worker \
  && mkdir -p /out/maps && cp --parents $(find apps/web/.next/server -name '*.map') apps/worker/dist/*.map /out/maps/ \
  && find apps/web/.next/standalone -path '*/.next/*' -name '*.map' -delete && rm -f /out/worker/dist/*.map \
  && mkdir -p /out/dbmate && cp "$(find node_modules/.pnpm -path '*@dbmate/linux-*/bin/dbmate' | head -1)" /out/dbmate/

# From a place in the log to a line of the source; kept by us, not on the server (scripts/where.mjs).
FROM scratch AS maps
COPY --from=build /out/maps /

FROM base AS runtime
# Nothing here is installed with them while the program runs.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx
WORKDIR /srv
COPY deploy/with-secrets.mjs /srv/
USER node
ENTRYPOINT ["node", "/srv/with-secrets.mjs"]

FROM runtime AS web
COPY --from=build /src/apps/web/.next/standalone ./
COPY --from=build /src/apps/web/.next/static ./apps/web/.next/static
ENV PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /srv/apps/web
CMD ["server.js"]

FROM runtime AS worker
COPY --from=build /out/worker/package.json ./package.json
COPY --from=build /out/worker/node_modules ./node_modules
COPY --from=build /out/worker/dist/main.js ./dist/main.js
CMD ["dist/main.js"]

FROM runtime AS tools
COPY --from=build /out/worker/package.json ./package.json
COPY --from=build /out/worker/node_modules ./node_modules
COPY --from=build /out/worker/dist/rekey.js ./dist/rekey.js
COPY --from=build /out/dbmate/dbmate /usr/local/bin/dbmate
COPY db/migrations ./db/migrations
COPY scripts/panel-operator.mjs ./scripts/panel-operator.mjs
COPY deploy/migrate.mjs deploy/watch.mjs deploy/watch-rules.mjs deploy/offsite-log.mjs deploy/s3.mjs ./deploy/
COPY packages/domain/src/legal-watch.ts ./packages/domain/src/legal-watch.ts
CMD ["deploy/migrate.mjs"]
