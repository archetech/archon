FROM node:22.23.4-trixie-slim AS builder

# npm ci, failing when it skips a native package this platform needs (#2064)
COPY scripts/npm-ci.mjs /usr/local/lib/npm-ci.mjs

WORKDIR /app

COPY package*.json ./
COPY packages/ ./packages/


RUN node /usr/local/lib/npm-ci.mjs
RUN npm run build

COPY services/herald/server ./herald/server/

RUN cd herald/server && node /usr/local/lib/npm-ci.mjs && npm run build

# Drop dev dependencies once everything is compiled.
RUN npm prune --omit=dev \
    && cd herald/server && npm prune --omit=dev

# The build needs devDependencies and the runtime needs none of them. Layers are
# additive, so pruning in a later layer of one image reclaims nothing -- the
# install has to happen in a stage that is discarded (#987).
FROM node:22.23.4-trixie-slim

WORKDIR /app

# Only what the process opens at runtime: the pruned dependency trees, the
# compiled output, and the workspace packages they resolve through. The data
# directory is an absolute path outside this tree (/app/server/data, per
# ARCHON_HERALD_DATA_DIR) and is supplied by a volume.
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/herald ./herald

WORKDIR /app/herald

CMD ["node", "server/dist/index.js"]
