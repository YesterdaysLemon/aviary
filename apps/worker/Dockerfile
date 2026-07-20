# syntax=docker/dockerfile:1.7
FROM node:22.23.1-alpine3.24 AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/worker/package.json ./apps/worker/package.json
COPY packages/asset-pipeline/package.json ./packages/asset-pipeline/package.json
COPY packages/config/package.json ./packages/config/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/domain/package.json ./packages/domain/package.json
COPY packages/providers/package.json ./packages/providers/package.json
COPY packages/storage/package.json ./packages/storage/package.json
RUN npm ci
COPY . .
RUN npm run build --workspace @canopy/worker

FROM node:22.23.1-alpine3.24 AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV NODE_OPTIONS=--enable-source-maps
ENV ASSET_ROOT=/data/assets

RUN addgroup -S canopy --gid 10001 \
	&& adduser -S canopy --uid 10001 --ingroup canopy \
	&& mkdir -p /data/assets \
	&& chown canopy:canopy /data/assets

COPY --from=build --chown=canopy:canopy /app/package.json /app/package-lock.json ./
COPY --from=build --chown=canopy:canopy /app/node_modules ./node_modules
COPY --from=build --chown=canopy:canopy /app/apps/worker ./apps/worker
COPY --from=build --chown=canopy:canopy /app/packages ./packages
COPY --from=build --chown=canopy:canopy /app/seed-assets/bootstrap-run.json ./seed-assets/bootstrap-run.json
COPY --from=build --chown=canopy:canopy /app/seed-assets/initial ./seed-assets/initial

USER canopy
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=5 \
	CMD node --input-type=module -e "const {Client}=await import('pg');const client=new Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:3000});try{await client.connect();await client.query('select 1')}finally{await client.end().catch(()=>{})}"
CMD ["node", "apps/worker/dist/index.js"]
