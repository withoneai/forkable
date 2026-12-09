# Third-party notices

Searchable is under the MIT License (see `LICENSE`). It ships with, or installs, the
third-party software below. Each keeps its own license. This file lists what you
redistribute when you share or host a fork.

## Files in this repository

### pgvector 0.8.7

- What: the prebuilt extension in `packages/pgvector/prebuilt/` (`vector.dylib` for
  macOS, `vector.so` for Linux x64 and arm64, the control file and the SQL scripts).
- Where it comes from: built from the pgvector 0.8.7 source for macOS
  (`packages/pgvector/scripts/build-darwin.sh`), and taken from the PGDG
  `postgresql-18-pgvector` packages for Linux (`packages/pgvector/scripts/fetch-pgdg.mjs`).
- License: PostgreSQL License. The full text is in `packages/pgvector/LICENSE`.
- Home: https://github.com/pgvector/pgvector

### Brand marks

The Searchable mark and lockup in `ui/src/assets/brand/`, `ui/public/` and `site/` belong to
One Systems, Inc. The MIT License covers the code, not the right to use the marks as your
own brand. Swap them for your own when you ship a fork under your name.

## Installed by `pnpm install` (not in the repository)

### PostgreSQL 18.4 (embedded-postgres)

- What: the PostgreSQL server binaries Searchable runs locally, from the
  `embedded-postgres` and `@embedded-postgres/<platform>` npm packages (version
  18.4.0-beta.17). The npm wrapper is MIT (Copyright (c) 2022 Lei Nelissen).
- PostgreSQL itself is under the PostgreSQL License:
  Portions Copyright (c) 1996-2026, PostgreSQL Global Development Group.
  Portions Copyright (c) 1994, The Regents of the University of California.
  Full text: https://www.postgresql.org/about/licence/
- The platform packages also bundle shared libraries PostgreSQL links against:
  OpenSSL (Apache-2.0), ICU (Unicode License), libxml2 (MIT), zlib (zlib License),
  zstd and lz4 (BSD), libedit (BSD), MIT Kerberos (MIT-style), libuuid (BSD), and
  GNU libiconv and libintl (LGPL-2.1, as separate shared libraries). Their notices
  travel inside those npm packages.

### PGlite (only used with `SEARCHABLE_DB=pglite`)

- What: PostgreSQL compiled to WebAssembly, from the npm packages `@electric-sql/pglite` 0.6.3
  (with its bundled `pg_trgm` and `unaccent`) and `@electric-sql/pglite-pgvector` 0.1.3 (pgvector
  0.8.7). `@electric-sql/pglite-socket` 0.3.3 is a development dependency, used only by the
  spike scripts in `packages/core/scripts/pglite-spike/`.
- License: Apache-2.0 for the packages (Electric DB Limited). PostgreSQL and pgvector inside
  them are under the PostgreSQL License. Their notices travel
  inside those npm packages.
- Home: https://pglite.dev

### Fonts in the web app

Bundled into `ui/dist` by Fontsource. All three are under the SIL Open Font License 1.1
(https://openfontlicense.org):

- Inter, Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter)
- JetBrains Mono, Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)
- Space Grotesk, Copyright 2020 The Space Grotesk Project Authors (https://github.com/floriankarsten/space-grotesk)

### Icons

Lucide (`lucide-react`), ISC License. Portions Copyright (c) Cole Bemis 2013-2022 as part
of Feather (MIT); all other copyright (c) Lucide Contributors 2022. https://lucide.dev

### Loaded at run time, not bundled

App logos (Gmail, HubSpot and the rest) load in the browser from
`https://assets.withone.ai/connectors/`. They are the marks of their owners and are not
part of this repository.

## npm dependencies

Every production dependency is under a license that allows use in an MIT project. Counted
with `pnpm licenses list --prod` on 2026-12-03:

| License | Packages |
|---|---|
| MIT | 118 |
| ISC | 10 (including lucide-react, which, once, split2, zod-to-json-schema) |
| OFL-1.1 | 3 (the fonts above) |
| BSD-2-Clause | 2 (dotenv, json-schema-typed) |
| BSD-3-Clause | 2 (fast-uri, qs) |
| Apache-2.0 | 1 (drizzle-orm) |

None is GPL or another copyleft license. `@withone/connect` is MIT from version 1.0.
Run `pnpm licenses list --prod` to see the current list.
