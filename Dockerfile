# Build stage compiles better-sqlite3; the runtime image has no compiler.
FROM node:24-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:24-slim
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
ENV NODE_ENV=production PORT=4520 OUTINGS_DB=/data/outings.db
USER node
EXPOSE 4520
CMD ["node", "src/server.mjs"]
