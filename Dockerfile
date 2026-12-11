# The exit bot as one always-on service (no port, outbound requests only). Build context: the repository root.
# Run it: node scripts/serve.ts (bot + hourly keeper). Settings come from environment variables (see the top of scripts/serve.ts).
# The tag and digest are the official Node 26.14.0 image on Debian bookworm; the digest is the multi-architecture index of that tag.
FROM node:26.14.0-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c

ENV NODE_ENV=production \
    BOT_STATE_DIR=/data/state \
    BOT_SECRETS_DIR=/data/keys \
    KEEPER_STATE_DIR=/data/keeper \
    BOT_RUN_UID=1000

WORKDIR /app

# The manifests first, so that the install layer is rebuilt only when a dependency changes. All workspaces are listed because the
# lockfile names them all; only the bot's own (and what they need) is installed.
COPY package.json package-lock.json ./
COPY packages/chain/package.json packages/chain/
COPY packages/wallet/package.json packages/wallet/
COPY packages/sender/package.json packages/sender/
COPY scripts/package.json scripts/
COPY apps/web/package.json apps/web/
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund --workspace @astro/scripts --include-workspace-root=false

COPY packages ./packages
COPY scripts ./scripts
COPY deployments ./deployments
# the stacks the bot serves, made from the deployment record. The image has no .git (the build context leaves it out), so the commit comes from Railway's
# variable, which a Dockerfile build sees only when it is declared here.
ARG RAILWAY_GIT_COMMIT_SHA
RUN mkdir -p apps/web/src/generated && node scripts/make-app-config.ts

# The data directory is a volume on the host. This image runs as the node user (uid 1000). A hosting volume is owned by root, and the
# host's documented fix is to start the container as root; if that is set, scripts/serve.ts hands the data directories to uid 1000
# and becomes that user before it reads or writes anything, so the bot and the keeper never run with root's rights.
RUN mkdir -p /data && chown node:node /data
USER node

CMD ["node", "scripts/serve.ts"]
