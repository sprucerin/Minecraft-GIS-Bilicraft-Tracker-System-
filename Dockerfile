# syntax=docker/dockerfile:1
FROM node:24-trixie-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html tsconfig.json vite.config.ts server.ts ./
COPY scripts/bundle.mjs scripts/
COPY src/ src/
COPY server/ server/
RUN npm run build

FROM node:24-trixie-slim AS base
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates python3 libgomp1 util-linux \
    && rm -rf /var/lib/apt/lists/*

# Only the existing local training worker needs Python. Use the same distro
# and interpreter in both stages, and keep pip and build tools out of runtime.
FROM base AS training
COPY requirements-training-linux.lock ./
RUN apt-get update && apt-get install -y --no-install-recommends python3-venv \
    && python3 -m venv .venv \
    && .venv/bin/python -m pip install --no-cache-dir --only-binary=:all: -r requirements-training-linux.lock \
    && .venv/bin/python -m pip check \
    && .venv/bin/python -m pip uninstall -y pip

FROM base AS production
ENV NODE_ENV=production HOME=/tmp
COPY --from=training /app/.venv .venv/
COPY training/train.py training/
COPY --from=build /app/dist/public dist/public/
COPY --from=build /app/dist/visitor dist/visitor/
COPY --from=build /app/dist/THIRD-PARTY-NOTICES.txt /app/dist/deploy.cjs /app/dist/statistics-worker.cjs dist/
USER 10001:10001
RUN node -e "require('node:sqlite')" && .venv/bin/python -I -B -c "import lightgbm,numpy,optuna,sklearn"
EXPOSE 3000 3001
# One directory lock for serve, check and init. flock -F execs Node in place.
ENTRYPOINT ["/bin/sh", "-ec", "umask 077; exec flock --verbose -n -F \"$BILICRAFT_DATA\" node dist/deploy.cjs \"$@\"", "mgis"]
CMD ["serve"]
