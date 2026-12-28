# Alpine keeps the image small, but argon2 compiles native code, so
# the build stage needs a toolchain Alpine doesn't ship by default.
FROM node:24-alpine AS build

WORKDIR /app

# python3, make and g++ are needed to build argon2 from source.
# They're installed in the build stage ONLY — the final image doesn't
# carry a C compiler around, which is both smaller and less useful to
# anyone who gets a shell in it.
RUN apk add --no-cache python3 make g++

# Copy manifests first, on their own. Docker caches each layer, and
# this one only invalidates when a dependency changes — so editing
# source doesn't trigger a fresh npm install every build.
COPY package*.json ./

# `npm ci` not `npm install`: it installs exactly what the lockfile
# says and fails if the lockfile is out of date, so the image is
# reproducible. --omit=dev leaves test and lint tooling out.
RUN npm ci --omit=dev

# ---------------------------------------------------------------

# Only the one-shot migration job needs the CLI. Install its locked
# version here so database startup never has to fetch an executable.
FROM node:24-alpine AS migrate
WORKDIR /app
COPY package*.json ./
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY migrations ./migrations
COPY scripts/apply-grants.js ./scripts/
USER node

FROM node:24-alpine AS runtime

WORKDIR /app

# Don't run as root. If the process is ever compromised, the attacker
# lands as an unprivileged user rather than owning the container.
# node:alpine ships a `node` user for exactly this.
USER node

COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package*.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node migrations ./migrations

# The scheduled cleanup and the no-op seed use the runtime image.
COPY --chown=node:node scripts ./scripts

ENV NODE_ENV=production

EXPOSE 3000

CMD ["node", "src/server.js"]
