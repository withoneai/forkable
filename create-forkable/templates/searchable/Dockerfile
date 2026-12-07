# Searchable for One's cloud agent pods: the built app plus Postgres 18 and pgvector.
# This image starts nothing on its own. The pod's entry script starts Postgres on
# the pod's disk (/data), the gate, then Searchable with SEARCHABLE_POD=1.

# Node pinned to 22.23.4, the first 22.x without the leaked eMudhra root
# (Oct 2026). Only bump forward.
FROM node:22.23.4-bookworm-slim AS build
RUN corepack enable
WORKDIR /app
COPY . /app
RUN pnpm install --frozen-lockfile \
    && pnpm --filter @searchable/ui build \
    && test -f ui/dist/index.html

FROM node:22.23.4-bookworm-slim

# Postgres 18 and pgvector from the PostgreSQL project's apt repository, so the
# vector extension never comes from Searchable's prebuilt macOS copy; gosu drops to
# the postgres and node users.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl gnupg gosu \
    && install -d /usr/share/postgresql-common/pgdg \
    && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
    && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends postgresql-18 postgresql-18-pgvector \
    && rm -rf /var/lib/apt/lists/*
RUN [ "$(node -v)" = "v22.23.4" ]

COPY --from=build /app /app

ENV SEARCHABLE_POD=1 \
    SEARCHABLE_HOSTED=1 \
    NODE_ENV=production
