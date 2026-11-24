# Calling Agex

AI voice calling SaaS by ARMEDIAS. Monorepo: Next.js web app, Fastify API, background worker.

| Path              | What                                                             |
| ----------------- | ---------------------------------------------------------------- |
| `apps/web`        | Public site, customer app (`/app`), admin (`/admin`) — Next.js   |
| `apps/api`        | REST API under `/api` — Fastify                                  |
| `apps/worker`     | Background jobs (pg-boss) + heartbeat                            |
| `packages/shared` | Env validation, error codes, logger                              |
| `packages/db`     | Postgres client, migration runner, `migrations/`, `bootstrap/`   |
| `infra/`          | Dockerfiles, compose, nginx, deploy scripts, VPS bootstrap guide |
| `docs/`           | Architecture and stage designs                                   |

## Database isolation

Calling Agex shares the ARMEDIAS Supabase project but lives in its own schemas
(`callingagex`, `callingagex_jobs`) and connects only as the `callingagex_app` role, which has no
access to other schemas. Migrations use their own history table, never `supabase db push`.

## Local development

Requirements: Node 22 (≥ 22.9), pnpm 9 (`corepack enable`), Docker, Supabase CLI.

```bash
pnpm install
supabase db start                       # local Postgres on :54322
cp packages/db/.env.example packages/db/.env
pnpm db:bootstrap:local                 # creates callingagex_app role + schemas locally
pnpm db:migrate
cp apps/api/.env.example apps/api/.env
cp apps/worker/.env.example apps/worker/.env
cp apps/web/.env.example apps/web/.env
pnpm dev                                # web :3000, api :4000, worker
```

Checks: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`.

## Deploying

See `infra/scripts/bootstrap-vps.md` (one-time) and `.github/workflows/`. Merges to `main` deploy staging;
tags `v*` deploy production after approval.
