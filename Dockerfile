# syntax=docker/dockerfile:1.7
#
# Container images for staging (founder decision 2026-12-18, AWS region Sydney; docs/STAGING_OPTIONS.md).
# DEPLOYMENT_AND_OPERATIONS §2: distroless Node, non-root, read-only file system at run time (set by the task definition).
#
# Targets:
#   api  - the API (default command), and with another command the worker, the CLIs and the migration runner:
#            dist/main.js                              API on PORT (3000)
#            dist/worker.js                            queue worker
#            dist/cli/carrier-lookups.js               carrier.lookups_due (D2), audit-anchor.js, audit-verify.js, ...
#            ../../packages/db/src/cli/migrate.ts      migrations (DATABASE_ADMIN_URL; Node type stripping)
#            ../../packages/db/src/cli/provision-role.ts, load-admin-units.ts, preflight-0041.ts, preflight-o08.ts
#            dist/cli/one06-drill.js                   ONE-06 drill data, summary and regression (STAGING_RUNBOOK §8)
#            dist/cli/bootstrap-tenant.js              the first shop and its owner (STAGING_RUNBOOK §6.1)
#            ../../packages/db/src/cli/on-database.ts  a read-only db command against another database (the drill copy)
#          The working directory is /app/apps/api; the entrypoint is node.
#   web  - the Next.js BFF and pages (standalone server) on PORT (3001); LSC_API_URL points at the API.
#
# Only the build runs npm; nothing is installed at run time. Install scripts are off (allowScripts in package.json
# lists none needed on Linux), optional packages are left out of the runtime (embedded PostgreSQL binaries, msgpackr
# native build): the runtime never starts a local PostgreSQL.

# Pinned by digest on 2027-01-01; the tag is kept for reading. Debian 13 since then: the distroless project no longer
# updates its Debian 12 images, so a fix would never have come there. Each digest is a multi-platform index (including
# linux/amd64 and linux/arm64), so the image is built for the platform of the builder: CI builds linux/amd64, and the
# staging tasks run x86_64 (infra/staging). Update both digests together, and keep both on the same Debian.
ARG NODE_IMAGE=node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6
ARG RUNTIME_IMAGE=gcr.io/distroless/nodejs24-debian13:nonroot@sha256:5fdb66b60fd1637afb585b529db7d4a3c58df77d6deecae93e6fb918844497fe

# ---- every dependency, for the build ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS deps
WORKDIR /src
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/db/package.json packages/db/
RUN npm ci --ignore-scripts --no-audit --no-fund

# ---- build -------------------------------------------------------------------------------------------------------
FROM deps AS build
COPY tsconfig.base.json ./
COPY apps/api apps/api
COPY apps/web apps/web
COPY packages/db packages/db
RUN npm run build -w @lsc/api
RUN LSC_NEXT_STANDALONE=1 npm run build -w @lsc/web
# Empty directories for the writable mounts of a read-only container (see the VOLUME lines below).
RUN mkdir -p /out/empty

# ---- production dependencies of the API and the migration runner --------------------------------------------------
FROM ${NODE_IMAGE} AS api-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/db/package.json packages/db/
RUN npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund -w @lsc/api -w @lsc/db \
 && mkdir -p apps/api/node_modules packages/db/node_modules

# ---- api ---------------------------------------------------------------------------------------------------------
FROM ${RUNTIME_IMAGE} AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=api-deps /app/node_modules node_modules
COPY --from=api-deps /app/apps/api/node_modules apps/api/node_modules
COPY --from=api-deps /app/packages/db/node_modules packages/db/node_modules
COPY package.json ./
COPY apps/api/package.json apps/api/
COPY --from=build /src/apps/api/dist apps/api/dist
COPY packages/db/package.json packages/db/
COPY packages/db/src packages/db/src
COPY packages/db/migrations packages/db/migrations
COPY packages/db/data packages/db/data
WORKDIR /app/apps/api
# With a read-only root file system (ECS readonlyRootFilesystem), /tmp is a task volume. ECS gives a volume the owner
# and mode of the directory declared here, so it is owned by nonroot (65532) and writable by the process.
COPY --from=build --chown=nonroot:nonroot /out/empty /tmp
VOLUME ["/tmp"]
USER nonroot
EXPOSE 3000
CMD ["--enable-source-maps", "dist/main.js"]

# ---- web ---------------------------------------------------------------------------------------------------------
FROM ${RUNTIME_IMAGE} AS web
ENV NODE_ENV=production PORT=3001 HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=build /src/apps/web/.next/standalone ./
COPY --from=build /src/apps/web/.next/static apps/web/.next/static
WORKDIR /app/apps/web
# Writable mounts of a read-only container, owned by nonroot (see the api target): /tmp and the Next.js cache.
COPY --from=build --chown=nonroot:nonroot /out/empty /tmp
COPY --from=build --chown=nonroot:nonroot /out/empty /app/apps/web/.next/cache
VOLUME ["/tmp", "/app/apps/web/.next/cache"]
USER nonroot
EXPOSE 3001
CMD ["server.js"]
