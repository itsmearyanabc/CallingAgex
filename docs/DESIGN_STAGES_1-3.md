# Calling Agex — Detailed Design: Stages 1–3

**Date:** 22 Nov 2026 · **Status:** Draft for approval (no code yet)
**Covers:** Stage 1 Foundation · Stage 2 Accounts & access · Stage 3 Minutes wallet & plans (manual top-up)
**Builds on:** [SYSTEM_ARCHITECTURE_V2.md](SYSTEM_ARCHITECTURE_V2.md), [ROADMAP_STEPS.md](ROADMAP_STEPS.md)

### Shared database decision (22 Nov 2026)
Calling Agex uses the **existing ARMEDIAS Supabase project**, isolated inside it. Built in Stage 1:

| Isolation layer | How |
|---|---|
| Schemas | All tables live in **`callingagex`**. The job queue lives in **`callingagex_jobs`**. Wherever this document says schema `app`, read `callingagex`. |
| Database user | Dedicated role **`callingagex_app`**: owns only those two schemas, has no grants on `public` or any ARMEDIAS schema, is not a superuser and cannot bypass RLS. |
| Resource limits | That role is capped at **15 connections**, with a 30 s statement timeout, 60 s idle-in-transaction timeout and 10 s lock timeout, so Calling Agex can't exhaust or lock up the ARMEDIAS database. |
| Public API | The Calling Agex schemas are **not exposed** through Supabase's Data API, and `anon`/`authenticated` have no access to them (checked in CI). |
| Migrations | Calling Agex has its own runner (`packages/db`) with its own history table, `callingagex.schema_migrations`. It **never uses `supabase db push`**, so the ARMEDIAS migration history is untouched. The runner refuses to run as any user other than `callingagex_app`, and a test fails if a migration touches anything outside `callingagex`. |
| One-time setup | `packages/db/bootstrap/bootstrap.sql`, run once by you in the Supabase SQL editor. It only creates the role and schemas. |

**✅ Auth resolved (22 Nov 2026): ARMEDIAS does not use Supabase Auth.** Calling Agex owns the project's Auth configuration:
- site URL `https://callingagex.armedias.com`
- redirect URLs
- Calling Agex-branded email templates and sender
- Turnstile captcha, 15-min JWT, TOTP MFA, email confirmation, leaked-password protection

⚠️ If ARMEDIAS ever adopts Supabase Auth in this project, it will share these users and settings. At that point Calling Agex should move to its own Supabase project.

**Known limits of sharing one project. Item 1 is resolved above; 2–4 still apply:**
1. **Supabase Auth is project-wide.** The following are shared between ARMEDIAS and Calling Agex:
   - users (`auth.users`)
   - sign-up/redirect URLs
   - email templates and SMTP sender
   - captcha and MFA settings
   - JWT expiry

   Changing them for Calling Agex (e.g. Turnstile captcha, 15-min JWT, Calling Agex-branded emails) would change them for ARMEDIAS too, and a person with an ARMEDIAS login would already "exist" in Calling Agex. This is only a problem if ARMEDIAS uses Supabase Auth.
2. **Backups and restores are project-wide.** Restoring Calling Agex to a point in time would roll ARMEDIAS back too. Mitigation: the nightly `pg_dump` covers only the `callingagex*` schemas, so Calling Agex can be restored on its own.
3. **Staging and production share the same schemas** in the Stage 1 workflows. A merge to `main` applies migrations to the database production uses. That's acceptable while there is no customer data. Before launch, either give staging its own schema pair or a separate free Supabase project.
4. **Shared compute.** Heavy Calling Agex load could slow ARMEDIAS. This is mitigated by the connection cap and timeouts; watch it in the Supabase dashboard.

### Domain decision (final, 22 Nov 2026)
Calling Agex runs on a subdomain of **armedias.com**. That zone is **already on Cloudflare** (nameservers `alla`/`john.ns.cloudflare.com`, proxied), so no DNS migration is needed. Email for armedias.com stays on Hostinger (MX `mx1/mx2.hostinger.com`). **Those records must not be touched.**

| URL | Serves |
|---|---|
| `https://callingagex.armedias.com/` | Marketing site (SEO), `/signup`, `/login`, `/app/*`, `/admin/*`, `/docs` |
| `https://callingagex.armedias.com/api/*` | API, routed by path: `/api/internal/*`, `/api/public/*`, later `/api/v1/*`, `/api/webhooks/*` |
| `https://callingagex-staging.armedias.com` | Staging (web + `/api`), behind Cloudflare Access |
| `https://callingagex-status.armedias.com` | Uptime Kuma, behind Cloudflare Access |

**Why one hostname with `/api` instead of `api.callingagex.armedias.com`:**
- Cloudflare's free Universal SSL covers only `armedias.com` and `*.armedias.com` (one level). Two-level names like `app.callingagex.armedias.com` would need Advanced Certificate Manager (~$10/month).
- One origin also removes CORS entirely, and cookies and the Bearer token stay first-party.

**Reading the rest of this document:**
- `<domain>` means `callingagex.armedias.com`.
- `api.<domain>/X` means `callingagex.armedias.com/api/X`.
- `staging.<domain>` means `callingagex-staging.armedias.com`.
- `status.<domain>` means `callingagex-status.armedias.com`.

---

# STAGE 1 — FOUNDATION

## 1.1 Technology choices

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript (strict) on **Node.js 22 LTS** | One language everywhere; AI agents are strongest here |
| Package manager / monorepo | **pnpm workspaces + Turborepo** | Free, fast, cached builds |
| Web | **Next.js (App Router)** | SSG for SEO pages, the same app serves `/app` and `/admin` |
| UI kit | Tailwind CSS + **shadcn/ui** + TanStack Table + Recharts | Free; standard SaaS-admin look; accessible |
| API | **Fastify** + `fastify-type-provider-zod` | Fast, schema-first, generates OpenAPI later for `/v1` |
| Validation | **zod**, shared between web and api | One schema, no drift |
| DB access | **Kysely** (typed SQL) over `postgres` driver; types generated from DB | Real SQL with types, no heavy ORM magic, works with RLS role switching |
| Migrations | **Supabase CLI** SQL migrations (`supabase/migrations`) | Source of truth is SQL; also runs local Supabase in Docker |
| Jobs | **pg-boss** (Postgres queue) | No Redis; transactional enqueue |
| Auth | **Supabase Auth** (email+password, email verification, TOTP MFA, Turnstile captcha) | Free, built-in, standard JWT |
| Email | Resend or Brevo (free tier) as Supabase SMTP + our notifications | Branded emails from `no-reply@<domain>` |
| Tests | Vitest (unit/integration), DB tests against local Supabase, Playwright (E2E, Stage 6+) | Free |
| Logging | pino (JSON) with redaction | Low overhead |
| Monitoring | Uptime Kuma (self-hosted); Sentry free tier optional | Free |

## 1.2 Repository layout

```
CallingAgex/
├─ apps/
│  ├─ web/                 Next.js: (marketing) · (auth) · app/ · admin/
│  ├─ api/                 Fastify: /internal/*, /public/*, later /v1/* and /webhooks/*
│  └─ worker/              pg-boss consumers + scheduled jobs (emails, receipts, hold expiry, invariant checks)
├─ packages/
│  ├─ db/                  Kysely instance, generated types, transaction helpers (withUser / withService)
│  ├─ shared/              zod schemas, error codes, money & GST maths, phone utils, role matrix
│  ├─ config/              eslint, tsconfig, prettier presets
│  └─ ui/                  shared shadcn components (optional, if web grows)
├─ supabase/
│  ├─ migrations/          0001_extensions.sql, 0002_identity.sql, 0003_billing.sql …
│  ├─ seed.sql             dev-only seed (plans, test org)
│  └─ tests/               SQL / DB tests (RLS, ledger)
├─ infra/
│  ├─ docker-compose.yml   prod stack
│  ├─ docker-compose.staging.yml
│  ├─ Caddyfile
│  └─ scripts/             deploy.sh, backup.sh, bootstrap-vps.md
├─ docs/                   these documents
└─ .github/workflows/      ci.yml, deploy-staging.yml, deploy-prod.yml
```

## 1.3 Environments

| Env | Where | Supabase | URLs |
|---|---|---|---|
| local | Developer machine, `supabase start` (Docker) | local | `localhost:3000` (web), `:4000` (api) |
| staging | Same VPS, separate Compose project, memory-capped | `calling-agex-dev` (free tier is fine here) | `callingagex-staging.armedias.com` (+ `/api`), Cloudflare Access-protected |
| prod | VPS | `calling-agex-prod` (**Pro before launch**, Mumbai) | `callingagex.armedias.com` (+ `/api`) |

### Configuration & secrets
- Each app validates its env at boot with zod and **refuses to start** if anything is missing.
- On the VPS: `/opt/callingagex/{prod,staging}/.env.{web,api,worker}`, owner root, mode `600`, passed to containers by Compose `env_file`.
- **Only `worker` receives `HUMANAWAAZ_API_KEY`** (Stage 4). Only `api` + `worker` receive `SUPABASE_SERVICE_ROLE_KEY` and `DATABASE_URL`. `web` gets only public values (Supabase URL + anon key, Turnstile site key, API base URL).
- GitHub Actions secrets: `VPS_HOST`, `VPS_SSH_KEY`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD_{DEV,PROD}`, `GHCR` uses `GITHUB_TOKEN`.

| Variable | web | api | worker |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | ✅ | — | — |
| `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | ✅ | — | — |
| `SUPABASE_URL`, `SUPABASE_JWKS_URL` | — | ✅ | ✅ |
| `DATABASE_URL` (pooler, session mode) | — | ✅ | ✅ |
| `SUPABASE_SERVICE_ROLE_KEY` | — | ✅ (admin user ops only) | ✅ |
| `EMAIL_API_KEY`, `EMAIL_FROM` | — | — | ✅ |
| `CORS_ORIGINS`, `APP_URL` | — | ✅ | ✅ |
| `HUMANAWAAZ_API_KEY` (Stage 4) | — | — | ✅ |

## 1.3a VPS profile (audited 22 Nov 2026) and how Calling Agex fits

| Fact | Value | Consequence |
|---|---|---|
| OS | Ubuntu 26.04.1 LTS, kernel 7.0 | Supported. **54 updates + reboot pending**; apply in a quiet window before Stage 1 deploys. |
| CPU | **1 vCPU** | The tightest limit. **Never build on the VPS**: images are built in GitHub Actions and only pulled. Staging runs **on demand only** (see below). |
| RAM | 3.8 GB total, ~3.1 GB available, 2 GB swap | Enough for prod Calling Agex (~1.3 GB capped) + the existing `armedias` app (~100 MB). |
| Disk | 48 GB, 38 GB free | Fine. Weekly `docker image prune` cron to keep it that way. |
| Web server | **nginx 1.28** owns 80/443; one site enabled (`armedias.com`) | **Use the existing nginx** as reverse proxy, adding a `callingagex.armedias.com` server block. **Caddy is dropped** from the design. |
| Process manager | PM2 (as root): `armedias` online; bulkshout, electralens-*, leylegal-* stopped | Calling Agex stays **separate**, in Docker containers as non-root users, so it's isolated from the root-run PM2 apps. |
| Docker | 29.8 installed | Ready. |
| Node | 22.23 (host) | Matches; containers carry their own Node 22 anyway. |
| Firewall | UFW active: OpenSSH, **3001/tcp**, 80, 443 open to anywhere | See security fixes below. |

### Containers (Docker Compose, prod)

| Service | Image | Binds to | Memory cap | Notes |
|---|---|---|---|---|
| `web` | ghcr.io/…/web | `127.0.0.1:3100` | 512 MB | `next start`, non-root user |
| `api` | ghcr.io/…/api | `127.0.0.1:4100` | 384 MB | non-root |
| `worker` | ghcr.io/…/api (same image, different command) | none | 384 MB | no inbound port |

- **All ports bind to `127.0.0.1` only.** Docker-published ports **bypass UFW**, so publishing on `0.0.0.0` would expose them to the internet even with the firewall on. Ports 3100/4100 avoid 3000/3001, which the existing apps may use.
- Total prod cap ≈ 1.3 GB, leaving ~1.7 GB headroom for the OS, nginx, `armedias` and page cache.
- CPU: `worker` gets `cpus: 0.5` and `web` and `api` get `cpus: 0.75` each, so a spike in one can't starve the `armedias` site.

### nginx server block for `callingagex.armedias.com` (design, not code)
- TLS: **Cloudflare Origin Certificate** for `callingagex.armedias.com` + `callingagex-staging.armedias.com`, stored in `/etc/ssl/callingagex/` (root, 600).
- `location /api/` → `http://127.0.0.1:4100`; `location /` → `http://127.0.0.1:3100`.
- Real client IP: `set_real_ip_from` Cloudflare ranges + `real_ip_header CF-Connecting-IP`.
- In this server block, **only Cloudflare IP ranges are allowed** (`allow` list + `deny all`). This locks the origin for Calling Agex without touching the armedias.com block.
- `client_max_body_size 2m` (uploads go directly to Supabase Storage), gzip, proxy timeouts 60 s, `server_tokens off`, security headers.
- Changes are applied with `nginx -t && systemctl reload nginx` (zero downtime for armedias.com).

### Staging on a 1-vCPU box
- Staging (`callingagex-staging.armedias.com`) uses the same images but is **stopped by default**. The deploy-staging workflow starts it, runs smoke tests, and leaves it up for review; a nightly cron stops it.
- Day-to-day development and testing happen locally (`supabase start` + `pnpm dev`) and in CI.

### Monitoring change
Run uptime checks **outside** the VPS with UptimeRobot's free plan (or Better Stack free), instead of self-hosting Uptime Kuma. If the VPS dies, the monitor still alerts, and it saves ~250 MB RAM. `callingagex-status.armedias.com` is dropped unless you want a public status page later.

### Upgrade trigger
Move to a larger Hostinger plan (e.g. 2 vCPU / 8 GB) when any of these is sustained for a week: load average > 0.8, available RAM < 700 MB, API p95 > 500 ms, or more than ~20 agents dialing at once. The move is the same "bootstrap new VPS" runbook; the database is off-box.

### Server security fixes found in the audit (do in Stage 1.5, your approval needed for each)
| # | Finding | Fix | Risk to existing site |
|---|---|---|---|
| S1 | **Port 3001 open to the internet** (UFW). Likely the `armedias` app's port, reachable directly and bypassing Cloudflare and nginx. | Confirm nginx proxies armedias.com to it, then `ufw delete allow 3001/tcp`. | None if nginx proxies it (verify first) |
| S2 | 80/443 open to all IPs; origin reachable without Cloudflare | Calling Agex is protected by the nginx allow-list above. Optionally restrict UFW 80/443 to Cloudflare ranges for the whole server. Only do this after confirming armedias.com doesn't renew certificates over HTTP-01 (certbot). | Medium; check certbot first |
| S3 | Everything runs and logs in as `root` | Create a `deploy` user with sudo + SSH key; disable root and password SSH logins after testing the new login | Low (keep a Hostinger console session open while testing) |
| S4 | 54 pending updates, reboot required | `apt upgrade` + reboot in a quiet hour; PM2 must have `pm2 startup` + `pm2 save` so `armedias` restarts after the reboot | ~1–2 min downtime for armedias.com |
| S5 | Docker publishes bypass UFW | Calling Agex binds to 127.0.0.1 only; audit `docker ps` for any other published ports | None |

## 1.4 Containers (Docker Compose, prod)

Superseded by the table in §1.3a above: three services (`web`, `api`, `worker`) behind the host's existing nginx, with no Caddy and no Uptime Kuma.

- Multi-stage builds on `node:22-alpine`. The prod image has no dev dependencies. `HEALTHCHECK` defined.
- Docker log driver `json-file` with `max-size=10m`, `max-file=5`.
- `restart: unless-stopped` on all. Watchtower is **not** used, because deploys come only from CI.

### Health endpoints
- `GET /health` returns `200 {status:"ok"}` if the process is alive (liveness).
- `GET /ready` returns `200` only if the DB responds within 2 s (readiness).
- Worker: writes a heartbeat every 30 s to `app.worker_heartbeats`, and Uptime Kuma checks it via `api /ready?worker=1` (stale > 2 min = down).

## 1.5 CI/CD

```mermaid
flowchart LR
  PR[Pull request] --> CI[ci.yml:<br/>install · lint · typecheck · unit tests ·<br/>supabase start · migrations · DB/RLS tests · build]
  CI -->|merge to main| ST[deploy-staging.yml:<br/>build images → GHCR ·<br/>supabase db push → dev ·<br/>ssh: compose pull && up -d ·<br/>smoke test /ready]
  ST -->|git tag v*| PRD[deploy-prod.yml:<br/>manual approval (GitHub environment) ·<br/>supabase db push → prod ·<br/>ssh deploy · smoke test · auto-rollback to previous tag if smoke fails]
```

Migration rules:
- Migrations are **forward-only**.
- Use the **expand → deploy → contract** pattern: add a column, ship code, then remove the old one in a later release, so the running version never breaks.
- Migrations that touch money tables need two-person review (you + AI review is acceptable at this stage).

Branch protection on `main`: PR required, CI green, no force-push.

## 1.6 VPS hardening checklist (bootstrap runbook)
1. Create a `deploy` user with sudo, then add your SSH key and the CI deploy key (restricted to the deploy script via `command=` in `authorized_keys`).
2. `sshd`: `PermitRootLogin no`, `PasswordAuthentication no`, optional non-default port.
3. UFW: default deny incoming. Allow SSH (your IP if static, else any + fail2ban). Allow **80/443 only from Cloudflare IP ranges** (script refreshes the list monthly).
4. fail2ban for sshd; `unattended-upgrades` for security patches.
5. Docker Engine + Compose plugin; the Docker daemon is not exposed on TCP.
6. Time sync (chrony); timezone UTC on the server (the app converts to IST).
7. Swap file 2 GB if RAM ≤ 4 GB.
8. If other ARMEDIAS sites share this VPS: confirm which web server owns 80/443, and route Calling Agex hostnames through it.

## 1.7 Cloudflare configuration (Stage 1 scope)

| Setting | Value |
|---|---|
| DNS | Add only `callingagex`, `callingagex-staging`, `callingagex-status`: A records → VPS IP, **proxied (orange cloud)**. Leave all existing armedias.com records (root, www, MX, SPF, Google verification) unchanged. |
| SSL/TLS | Full (strict); Origin Certificate (15-year) installed in Caddy; Always Use HTTPS; HSTS (after verifying); min TLS 1.2; TLS 1.3 on |
| Security | WAF free managed rules ON; Security level Medium; Browser Integrity Check ON. **Bot Fight Mode OFF:** on the free plan it applies to the whole armedias.com zone, can't be skipped for paths, and would block legitimate API clients and webhooks (and could affect other ARMEDIAS sites). Bots are handled by Turnstile on forms + WAF + rate limits instead. |
| Rate limiting (1 free rule) | `/auth/*` and `/admin/login` paths: 20 req / 10 s per IP → block 1 min (tune later) |
| Zero Trust Access | Applications: `callingagex.armedias.com/admin*` and `/api/internal/admin*`, `callingagex-staging.armedias.com`, `callingagex-status.armedias.com`; policy = allowed staff emails, one-time PIN |
| Caching | Cache rule (hostname `callingagex.armedias.com`): bypass for `/api/*`, `/app*`, `/admin*`, `/auth*`; standard for static assets and marketing pages |
| Rules scope | Every Calling Agex WAF, cache and rate-limit rule is filtered by hostname `callingagex*.armedias.com`, so other ARMEDIAS sites are unaffected |
| Turnstile | One widget (managed mode) for `<domain>`; secret key goes into Supabase Auth captcha settings |
| Email | Send app emails from `no-reply@callingagex.armedias.com` (verify the **subdomain** with Resend/Brevo: their DKIM + SPF/return-path records go on `callingagex.armedias.com`). This leaves the root SPF (`include:_spf.mail.hostinger.com`) and Hostinger mail untouched. Later: tighten root DMARC from `p=none` once reports look clean. |

## 1.8 Logging rules
- Every request gets a `request_id` (from the `cf-ray` header if present, else a UUID), which is returned in the `X-Request-Id` header and every error body.
- Log fields: `time, level, request_id, method, route, status, duration_ms, user_id, org_id, staff`.
- **Redacted:** `authorization`, `cookie`, `password`, `token`, `phone` (keep the last 4 digits), `email` (mask the local part), any `transcript`.
- Levels: `info` in prod, `debug` in staging.

## Stage 1 acceptance
- [ ] `pnpm dev` runs web + api + worker locally against local Supabase.
- [ ] CI runs on a PR and blocks merge if any check fails.
- [ ] Merge to `main` deploys staging automatically; tagging deploys prod after approval.
- [ ] `https://<domain>` shows a placeholder through Cloudflare. Direct requests to the VPS IP on 443 are refused.
- [ ] Uptime Kuma alerts you when api `/ready` fails.
- [ ] No secrets in the repo (secret scanning enabled, `.env*` ignored).

---

# STAGE 2 — ACCOUNTS & ACCESS

## 2.1 Database security model (important)

1. **All app tables live in a private `app` schema** that is **not exposed** through Supabase's public Data API (PostgREST). The browser can only use Supabase **Auth**; all data goes through our API. This removes the most common Supabase data-leak risk (tables readable with the public anon key).
2. **RLS is still enabled on every table** as a second wall.
3. The API uses **two connection modes** (in `packages/db`):
   - `withUser(jwtClaims, fn)` opens a transaction and runs `SET LOCAL ROLE authenticated` + `set_config('request.jwt.claims', <claims>, true)`. **RLS applies**, and `auth.uid()` works inside policies. This is used for all customer reads and simple writes.
   - `withService(fn)` uses the privileged role with **no RLS**. It is used **only** for (a) admin routes after the staff check, (b) the worker, and (c) calling money functions. Every use is code-reviewed, and lint rule `no-service-in-customer-routes` forbids importing it in customer route files.
4. **Money functions** (Stage 3) are `SECURITY DEFINER` with pinned `search_path`. `EXECUTE` is revoked from `public`, `anon` and `authenticated`, and granted only to the service role.
5. **Insert-only tables** (`audit_logs`, `ledger_entries`): `UPDATE`, `DELETE` and `TRUNCATE` are revoked from all application roles. Triggers raise an exception as a backstop.

## 2.2 Enums

| Enum | Values |
|---|---|
| `org_type` | `direct`, `reseller`, `reseller_client` |
| `org_status` | `active`, `suspended`, `closed` |
| `org_role` | `owner`, `admin`, `manager`, `member`, `viewer` (rank 50/40/30/20/10) |
| `staff_role` | `super_admin`, `admin`, `finance`, `support` |
| `actor_type` | `customer`, `staff`, `system` |

## 2.3 Tables (schema `app`)

All tables have `created_at timestamptz not null default now()`. Mutable tables also have `updated_at` (maintained by trigger). Primary keys are `uuid default gen_random_uuid()` unless noted. Case-insensitive text uses `citext`.

### `organizations`
| Column | Type | Constraints / notes |
|---|---|---|
| id | uuid | PK |
| type | org_type | not null default `direct` |
| parent_org_id | uuid | FK → organizations(id); **CHECK** (`type='reseller_client'`) ⇔ (`parent_org_id is not null`) |
| name | text | not null, length 2–120 |
| slug | citext | unique, `^[a-z0-9-]{3,40}$` |
| status | org_status | not null default `active` |
| industry | text | nullable (from onboarding) |
| state_code | char(2) | nullable; Indian state GST code (e.g. `27` = Maharashtra), used to pick CGST+SGST vs IGST |
| gstin | text | nullable; CHECK GSTIN regex `^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$` |
| billing_name, billing_address | text, jsonb | nullable; printed on receipts |
| timezone | text | default `Asia/Kolkata` |
| created_by | uuid | FK → auth.users |
| suspended_reason | text | nullable |

Indexes: `(parent_org_id)`, `(status)`, trigram index on `name` (admin search).

### `profiles`
| Column | Type | Notes |
|---|---|---|
| id | uuid | PK, FK → auth.users(id) ON DELETE CASCADE |
| full_name | text | |
| phone | text | E.164, nullable |
| avatar_url | text | |
| last_seen_at | timestamptz | updated at most every 5 min |

Created automatically by a trigger on `auth.users` insert.

### `org_members`
| Column | Type | Notes |
|---|---|---|
| org_id | uuid | FK → organizations ON DELETE CASCADE |
| user_id | uuid | FK → auth.users ON DELETE CASCADE |
| role | org_role | not null |
| invited_by | uuid | nullable |
| PK | (org_id, user_id) | |

Index: `(user_id)`. Trigger: **each org must keep at least one `owner`**. Blocks deleting or demoting the last owner.

### `invitations`
| Column | Type | Notes |
|---|---|---|
| id | uuid | PK |
| org_id | uuid | FK |
| email | citext | not null |
| role | org_role | not `owner` (CHECK) |
| token_hash | bytea | unique; SHA-256 of a 32-byte random token (the raw token is only in the email link) |
| invited_by | uuid | not null |
| expires_at | timestamptz | default now() + 7 days |
| accepted_at, revoked_at | timestamptz | nullable |

Partial unique index: `(org_id, email) WHERE accepted_at IS NULL AND revoked_at IS NULL`.

### `org_settings`
| Column | Type | Default |
|---|---|---|
| org_id | uuid | PK, FK |
| calling_window_start / end | time | `10:00` / `19:00` (⚖️ confirm legal window) |
| low_balance_minutes | int | 50 |
| transcript_retention_days | int | 180 (CHECK 30–1095) |
| notify_emails | citext[] | `{}` (extra recipients for alerts) |

### `platform_staff`
| Column | Type | Notes |
|---|---|---|
| user_id | uuid | PK, FK → auth.users |
| role | staff_role | not null |
| is_active | boolean | default true |
| created_by | uuid | nullable (null only for the seed super-admin) |
| last_login_at | timestamptz | |

### `platform_settings` (single row)
`id smallint PK CHECK (id=1)`, `company_legal_name`, `company_gstin`, `company_state_code`, `company_address jsonb`, `bank_details jsonb` (shown on the purchase-request screen), `receipt_prefix text default 'AGX'`, `support_email`, `default_rate_paise int default 500`, `gst_rate_bp int default 1800`.

### `audit_logs` (insert-only)
| Column | Type | Notes |
|---|---|---|
| id | bigint identity | PK |
| occurred_at | timestamptz | default now() |
| actor_type | actor_type | |
| actor_user_id | uuid | nullable for system |
| org_id | uuid | nullable (platform-level actions) |
| action | text | e.g. `org.member.role_changed`, `billing.purchase.confirmed`, `admin.org.suspended` |
| target_type, target_id | text, text | |
| reason | text | required for staff money/suspension actions (enforced in API) |
| before, after | jsonb | changed fields only |
| ip | inet | from `cf-connecting-ip` |
| user_agent | text | truncated to 300 chars |
| request_id | text | |

Indexes: `(org_id, occurred_at desc)`, `(actor_user_id, occurred_at desc)`, `(action)`.

### `worker_heartbeats`
`worker_id text PK, last_beat_at timestamptz, version text`.

## 2.4 RLS helper functions
- `app.org_role_rank(role) → int` (immutable).
- `app.has_org_role(p_org uuid, p_min org_role) → bool` (`SECURITY DEFINER`, stable). True if `auth.uid()` is a member of `p_org` with rank ≥ min, **or** (phase 2) an `admin`+ of `p_org`'s parent reseller org.
- `app.is_active_org(p_org) → bool`. Suspended orgs get read-only access (writes are blocked by policy).

## 2.5 RLS policies

| Table | SELECT | INSERT | UPDATE | DELETE |
|---|---|---|---|---|
| organizations | `has_org_role(id,'viewer')` | via function `create_organization` only | `has_org_role(id,'admin')` (limited columns via API) | none (closure is a staff action) |
| profiles | own row, or user shares an org with you | trigger only | own row | none |
| org_members | `has_org_role(org_id,'viewer')` | via invitation acceptance function | `has_org_role(org_id,'admin')`; can't raise anyone above own rank | `has_org_role(org_id,'admin')` or self (leave org) |
| invitations | `has_org_role(org_id,'admin')` | `has_org_role(org_id,'admin')` | revoke: admin | none |
| org_settings | viewer | function | admin | none |
| platform_staff, platform_settings | none (service only) | none | none | none |
| audit_logs | `has_org_role(org_id,'admin')` (customers see their org's log) | service only | never | never |

## 2.6 Role permission matrix (Stages 2–3)

| Action | owner | admin | manager | member | viewer |
|---|---|---|---|---|---|
| View dashboard, wallet balance | ✅ | ✅ | ✅ | ✅ | ✅ |
| Edit org profile / GSTIN / settings | ✅ | ✅ | — | — | — |
| Invite / remove members, change roles | ✅ | ✅ (not owners) | — | — | — |
| Transfer ownership | ✅ | — | — | — | — |
| View ledger & purchases, download receipts | ✅ | ✅ | ✅ | — | — |
| Request a minute purchase | ✅ | ✅ | — | — | — |
| View org audit log | ✅ | ✅ | — | — | — |

Defined once in `packages/shared/permissions.ts` and used by both API guards and UI (hiding buttons). The **API guard is the real check**.

| Staff action | super_admin | admin | finance | support |
|---|---|---|---|---|
| View all orgs/users/ledgers | ✅ | ✅ | ✅ | ✅ |
| Suspend / unsuspend org | ✅ | ✅ | — | — |
| Reset a user's MFA, resend verification | ✅ | ✅ | — | ✅ |
| Manage plans | ✅ | ✅ | — | — |
| Record purchase | ✅ | ✅ | ✅ | — |
| Confirm purchase / adjust minutes / void | ✅ | — | ✅ | — |
| Manage staff accounts, platform settings | ✅ | — | — | — |

💡 Optional **two-person rule:** the staff member who *records* a purchase cannot *confirm* it (toggle in platform settings; off while you're the only staff).

## 2.7 Authentication flows

### Customer sign-up
```mermaid
sequenceDiagram
  actor U as User
  participant W as web (/signup)
  participant SA as Supabase Auth
  participant API
  participant DB
  U->>W: name, email, password + Turnstile
  W->>SA: signUp(email, password, captchaToken, data:{full_name})
  SA->>DB: auth.users insert → trigger creates app.profiles
  SA-->>U: verification email (branded, our SMTP)
  U->>W: clicks link → /auth/callback
  W->>SA: exchange code → session (httpOnly cookies via @supabase/ssr)
  W->>API: GET /internal/me  (Bearer access token)
  API-->>W: {memberships: []}
  W-->>U: redirect /onboarding
  U->>W: business name, industry, state, GSTIN (optional)
  W->>API: POST /internal/orgs
  API->>DB: create_organization(): org + owner membership + org_settings + wallet (one transaction)
  API-->>W: org
  W-->>U: /app (dashboard)
```
- Password policy: min 10 characters, Supabase leaked-password protection ON.
- Unverified emails cannot log in (Supabase "Confirm email" ON).
- A user can create at most **3 orgs** (anti-abuse; staff can raise it).
- Google sign-in: designed for, switched off at launch.

### Login, reset, MFA
- `/login`: email + password + Turnstile. If the user enrolled TOTP, they're challenged for the code (AAL2).
- `/forgot-password` → email link → `/auth/reset` sets a new password, and all other sessions are revoked.
- Customer MFA is optional (setting in `/app/settings/security`); an org owner can **require MFA for all members** (setting enforced by the API: rejects AAL1 tokens for that org).

### Admin login (`/admin`)
```mermaid
sequenceDiagram
  actor S as Staff
  participant CFA as Cloudflare Access
  participant W as web (/admin/login)
  participant SA as Supabase Auth
  participant API
  S->>CFA: open <domain>/admin
  CFA-->>S: email one-time PIN (staff emails only)
  S->>W: email + password + Turnstile
  W->>SA: signInWithPassword
  W->>API: GET /internal/admin/session
  API->>API: verify JWT · platform_staff active?
  alt not staff
    API-->>W: 404 → W signs out, shows generic "invalid credentials"
  else staff, no TOTP enrolled
    W-->>S: force TOTP enrolment (QR) → verify
  else staff with TOTP
    W-->>S: enter 6-digit code → AAL2
  end
  W-->>S: /admin dashboard
```
- **No sign-up link** on `/admin`. Staff are created by a super-admin: `POST /internal/admin/staff` sends a Supabase invite email and inserts `platform_staff`.
- The first super-admin is created by a one-off CLI script (`pnpm admin:create-super`) run on the server.
- **Every `/internal/admin/*` request requires:** valid JWT + `aal = aal2` + active `platform_staff` row (checked in DB each request, cached ≤ 30 s) + role permission.
- Admin UI idle timeout: 30 min (client-side sign-out). JWT expiry is set to 15 min project-wide; refresh tokens rotate.
- Non-staff hitting `/admin/*` (except `/admin/login`) get **404**, not 403, so the area isn't advertised.
- 💡 Staff should use a **separate email** from any customer account.

### Token handling between web and API
- Browser and Next.js server send `Authorization: Bearer <supabase access token>` to `api.<domain>`.
- The API verifies JWTs **locally** using Supabase's JWKS (asymmetric signing keys, cached), so there's no network call per request. It checks `exp`, `aud=authenticated`, `iss`, `email_confirmed`, and `aal` where required.
- **Org context:** header `X-Org-Id`. The API confirms membership (and suspension status) before the handler runs, then opens `withUser`.
- CORS: only `https://<domain>` (and staging). Credentials are not needed because we use the bearer header, not cookies, for the API.

## 2.8 API request pipeline (Fastify)
1. `request-id`
2. Security headers (helmet)
3. CORS
4. Body limit (1 MB default; uploads go to Storage via signed URL)
5. **Rate limit**, in-memory per IP and per user: auth-sensitive endpoints 10/min, general 120/min
6. **Auth**: JWT verify → `req.user`
7. **Org context** (`X-Org-Id`) → `req.org`, `req.role`
8. **Staff guard** for `/internal/admin/*`
9. **zod validation** of params, query and body
10. Handler (inside `withUser` or `withService`)
11. Audit write for mutating actions (same transaction)
12. **Error mapper** → `{ error: { code, message, request_id, details? } }`

Standard error codes: `unauthenticated`, `forbidden`, `not_found`, `validation_failed`, `conflict`, `rate_limited`, `org_suspended`, `mfa_required`, `insufficient_minutes`, `internal_error`.

## 2.9 Stage 2 API endpoints

**Customer (`/internal`, JWT):**
| Method & path | Role | Purpose |
|---|---|---|
| GET `/me` | any | profile, memberships (org, role), MFA status |
| PATCH `/me` | any | name, phone |
| POST `/orgs` | any verified user | onboarding: create org (limit 3) |
| GET `/orgs/:orgId` · PATCH | viewer · admin | org profile, GSTIN, billing address, state |
| GET `/orgs/:orgId/settings` · PATCH | viewer · admin | org settings |
| GET `/orgs/:orgId/members` | viewer | list |
| PATCH `/orgs/:orgId/members/:userId` | admin | change role (rank rules) |
| DELETE `/orgs/:orgId/members/:userId` | admin / self | remove / leave |
| POST `/orgs/:orgId/transfer-ownership` | owner | to an existing admin |
| GET · POST `/orgs/:orgId/invitations` | admin | list / invite (email, role) |
| DELETE `/orgs/:orgId/invitations/:id` | admin | revoke |
| POST `/invitations/accept` | any verified user | `{token}`; email must match |
| GET `/orgs/:orgId/audit-logs` | admin | cursor-paginated |

**Admin (`/internal/admin`, staff + AAL2):**
| Method & path | Staff role | Purpose |
|---|---|---|
| GET `/session` | any staff | staff profile + role |
| GET `/orgs` | any | search (name, slug, email, GSTIN), filter (status, type), sort, cursor |
| GET `/orgs/:id` | any | full detail incl. members, wallet summary |
| POST `/orgs/:id/suspend` · `/unsuspend` | admin+ | reason required |
| GET `/users` · `/users/:id` | any | search by email/phone; memberships, last sign-in |
| POST `/users/:id/reset-mfa` · `/resend-verification` | support+ | via Supabase admin API |
| GET · POST · PATCH `/staff` | super_admin | manage staff |
| GET `/audit-logs` | any | global, filterable |
| GET · PATCH `/platform-settings` | super_admin | company/GST/bank details |

## 2.10 Web routes (Stage 2)

| Route | Notes |
|---|---|
| `/signup`, `/login`, `/forgot-password`, `/auth/callback`, `/auth/reset`, `/auth/verify` | Public, Turnstile |
| `/invite/[token]` | Accept invitation (prompts login/sign-up) |
| `/onboarding` | Create first org |
| `/app` | Shell + placeholder dashboard (filled in Stage 6) |
| `/app/team`, `/app/settings/{organization,security,profile}`, `/app/audit` | |
| `/admin/login` | Staff login + MFA |
| `/admin` | Overview placeholder |
| `/admin/orgs`, `/admin/orgs/[id]`, `/admin/users`, `/admin/users/[id]`, `/admin/staff`, `/admin/audit`, `/admin/settings` | |

Next.js middleware enforces session presence for `/app/*` and `/admin/*`, but **all real authorization happens in the API**. `/app` and `/admin` pages send `X-Robots-Tag: noindex`.

## Stage 2 acceptance
- [ ] Sign-up → verify → onboarding → dashboard works end-to-end; bots without Turnstile are rejected.
- [ ] **RLS isolation suite:** for every `app` table, a user of org A cannot select, insert, update or delete rows of org B (run both through the API and directly with `withUser`).
- [ ] The public Supabase Data API cannot see any `app` table (tested with the anon key).
- [ ] Role matrix tests: every endpoint × every role returns the expected allow/deny.
- [ ] The last owner cannot be removed or demoted.
- [ ] `/admin/*` returns 404 to non-staff; staff without TOTP cannot reach anything but enrolment; AAL1 staff tokens are rejected.
- [ ] Every staff mutating action produces an audit row with actor, reason, before/after.

---

# STAGE 3 — MINUTES WALLET & PLANS (manual top-up)

## 3.1 Money rules
- **Money is stored as integer paise (`bigint`). Minutes are stored as integers.** No floats anywhere.
- **Plan price:** `subtotal = minutes × rate_paise` (default 500); `gst = round_half_up(subtotal × gst_rate_bp / 10000)` (default 1800 = 18%); `total = subtotal + gst`.
  - 1,000 min → 500,000 + 90,000 = **590,000 paise = ₹5,900** ✔
  - At ₹5/min, GST is always a whole number of paise. Rounding only matters for custom rates.
- **GST type:** if `org.state_code = platform.company_state_code`, split into **CGST 9% + SGST 9%**; otherwise **IGST 18%**. If the state is missing, the purchase can't be confirmed (admin must fill it). ⚖️ Confirm the receipt/invoice format with your CA.
- **Minutes never expire.**
- **Revenue is recognised at usage** (each used minute carries the rate of the lot it came from). Reports can show both "sold" and "consumed" revenue.

## 3.2 Tables (schema `app`)

### `plans`
| Column | Type | Notes |
|---|---|---|
| id | uuid | PK |
| code | citext | unique (`starter-100`, `pro-1000`) |
| name | text | |
| description | text | |
| minutes | int | CHECK > 0 |
| rate_paise | int | CHECK > 0; default from platform settings (500) |
| gst_rate_bp | int | default 1800 |
| subtotal_paise | bigint | **generated**: `minutes * rate_paise` |
| features | jsonb | `{max_agents, max_concurrent_campaigns, api_access, priority_support}`; validated by zod |
| visibility | text | `public` \| `hidden` \| `reseller` |
| is_active | boolean | default true |
| sort_order | int | |
| badge | text | e.g. "Most popular" |

Plans are **never deleted once referenced**, only deactivated. Editing a plan never changes past purchases, because purchases keep a snapshot.

### `wallets`
| Column | Type | Notes |
|---|---|---|
| org_id | uuid | PK, FK |
| available_minutes | int | can go **negative** only through call overrun (see 3.4) |
| held_minutes | int | CHECK ≥ 0 |
| deficit_minutes | int | CHECK ≥ 0; overrun not yet covered by any lot |
| lifetime_credited_minutes | bigint | |
| lifetime_used_minutes | bigint | |
| updated_at | timestamptz | |

`wallets` is a **cache** that is always updated in the same transaction as the ledger. It is never written any other way.

### `minute_lots`
| Column | Type | Notes |
|---|---|---|
| id | uuid | PK |
| org_id | uuid | FK |
| source | text | `purchase` \| `grant` \| `adjustment` \| `transfer` (phase 2) |
| minutes_total | int | CHECK > 0 |
| minutes_remaining | int | CHECK `0 ≤ remaining ≤ total` |
| rate_paise | int | revenue per minute excl. GST (0 for free grants) |
| purchase_id | uuid | nullable FK |

Partial index: `(org_id, created_at) WHERE minutes_remaining > 0`, so FIFO lookup is fast.

### `purchase_requests`
| Column | Type | Notes |
|---|---|---|
| id | uuid | PK |
| org_id | uuid | FK |
| plan_id | uuid | FK |
| quote | jsonb | snapshot `{minutes, rate_paise, subtotal, gst, total}` at request time |
| note | text | customer note (e.g. "paid via UPI ref 1234") |
| status | text | `open` \| `fulfilled` \| `cancelled` |
| requested_by | uuid | |
| handled_by, handled_at | uuid, timestamptz | |

### `purchases`
| Column | Type | Notes |
|---|---|---|
| id | uuid | PK |
| org_id | uuid | FK |
| purchase_request_id | uuid | nullable FK |
| plan_id | uuid | nullable (custom purchase) |
| plan_snapshot | jsonb | name, code, features at time of purchase |
| minutes | int | CHECK > 0 |
| rate_paise | int | |
| subtotal_paise, gst_paise, total_paise | bigint | CHECK `total = subtotal + gst` |
| gst_rate_bp | int | |
| gst_type | text | `cgst_sgst` \| `igst` |
| cgst_paise, sgst_paise, igst_paise | bigint | split amounts |
| buyer_snapshot | jsonb | org billing name, address, GSTIN, state at confirmation |
| payment_method | text | `bank_transfer` \| `upi` \| `cheque` \| `cash` \| `other` (later `gateway`) |
| payment_reference | text | UTR / UPI ref; **unique where not null and status ≠ void** (prevents recording one payment twice) |
| proof_path | text | Storage path (private bucket `payment-proofs`) |
| paid_at | timestamptz | |
| status | text | `pending` \| `confirmed` \| `void` |
| receipt_number | text | unique; assigned at confirmation, e.g. `AGX/2026-27/00001` |
| recorded_by, confirmed_by, voided_by | uuid | |
| confirmed_at, voided_at | timestamptz | |
| void_reason | text | |

### `credit_holds`
| Column | Type | Notes |
|---|---|---|
| id | uuid | PK |
| org_id | uuid | FK |
| purpose | text | `test_call` \| `campaign_chunk` (used in Stages 4–5) |
| ref_id | uuid | the chunk / test call |
| minutes_held | int | CHECK > 0 |
| minutes_remaining | int | CHECK ≥ 0 |
| status | text | `active` \| `settled` \| `released` \| `expired` |
| expires_at | timestamptz | default now() + 24h |

Index: `(status, expires_at) WHERE status='active'`.

### `ledger_entries` (immutable)
| Column | Type | Notes |
|---|---|---|
| id | bigint identity | PK |
| org_id | uuid | FK |
| entry_type | text | see table below |
| available_delta | int | change to `available_minutes` |
| held_delta | int | change to `held_minutes` |
| lot_id | uuid | nullable |
| hold_id | uuid | nullable |
| purchase_id | uuid | nullable |
| call_id | uuid | nullable (Stage 5) |
| revenue_paise | bigint | default 0 (usage entries: minutes × lot rate) |
| cost_paise | bigint | default 0 (usage entries: minutes × provider cost, 250) |
| available_after, held_after | int | snapshot for easy statements |
| idempotency_key | text | **UNIQUE NOT NULL** |
| actor_type, actor_user_id | | |
| reason | text | required for adjustments |

Indexes: `(org_id, id desc)` for statements, `(purchase_id)`, `(call_id)`.

| entry_type | available_delta | held_delta | When |
|---|---|---|---|
| `purchase_credit` | +m | 0 | purchase confirmed |
| `grant_credit` | +m | 0 | free/bonus minutes by staff |
| `adjustment_debit` | −m | 0 | staff correction |
| `hold` | −m | +m | before a call or chunk |
| `hold_release` | +m | −m | unused hold returned |
| `usage` | 0 or −m | −m or 0 | answered call settled (from hold first, then available) |
| `deficit_recovery` | 0 | 0 | a new lot pays off earlier overrun (revenue recorded) |
| `purchase_void` | −m | 0 | voiding a confirmed purchase (only unused minutes) |

## 3.3 Invariants (checked by tests **and** by a nightly worker job that alerts staff)
- **I1:** `wallets.available_minutes = Σ ledger.available_delta` and `wallets.held_minutes = Σ ledger.held_delta` (per org).
- **I2:** `Σ minute_lots.minutes_remaining − wallets.deficit_minutes = available_minutes + held_minutes`.
- **I3:** `held_minutes = Σ credit_holds.minutes_remaining WHERE status='active'`.
- **I4:** every confirmed purchase has exactly one `purchase_credit` entry and one lot.
- **I5:** `Σ usage minutes per call = ceil(duration/60)` for answered calls (Stage 5).

## 3.4 Database functions (SECURITY DEFINER, service-only)

All functions **lock the org's `wallets` row first** (`SELECT … FOR UPDATE`), then lots, then holds. This consistent lock order means no deadlocks. All are **idempotent**: if `idempotency_key` already exists in the ledger, they return the earlier result without changing anything.

| Function | Logic |
|---|---|
| `create_organization(user, name, …)` | Insert org, owner membership, settings, and a wallet with zeros. |
| `credit_minutes(org, source, minutes, rate_paise, purchase_id, idem_key, actor, reason)` | Lock wallet. Insert lot. **If `deficit_minutes > 0`:** take `d = min(deficit, minutes)` from the new lot, insert `deficit_recovery` (revenue = d × rate), and reduce deficit. Insert `purchase_credit`/`grant_credit` with available_delta = +minutes. Update wallet. |
| `confirm_purchase(purchase_id, actor)` | Lock purchase (must be `pending`). Require the org's state to be set. Compute the GST split and snapshot the buyer. Assign the receipt number from `receipt_sequences` (row lock per financial year → gapless). Set `confirmed`. Call `credit_minutes(..., idem='purchase:'||id)`. Enqueue `receipt.generate` and `email.minutes_credited`. |
| `void_purchase(purchase_id, actor, reason)` | Pending → just void. Confirmed → only if its lot still has all minutes remaining (otherwise reject; staff use an adjustment instead). Then `purchase_void` entry, lot remaining → 0, status `void`. |
| `adjust_minutes(org, delta, reason, actor, idem)` | delta > 0 → `credit_minutes(source='adjustment', rate 0)`. delta < 0 → consume FIFO from lots; cannot exceed available (reject otherwise); `adjustment_debit`. |
| `reserve_minutes(org, minutes, purpose, ref_id, idem, ttl)` | Lock wallet. Org must be `active`. If `available_minutes < minutes` → raise `insufficient_minutes`. Insert hold. `hold` entry (−m available, +m held). Return hold_id. |
| `settle_usage(hold_id, call_id, billed_minutes, cost_paise_per_min, idem='usage:'||call_id)` | Lock wallet + hold. `from_hold = min(billed, hold.remaining)`, `extra = billed − from_hold`. Consume `billed` minutes FIFO from lots, writing one `usage` row per lot touched (revenue = m × lot.rate, cost = m × cost). If lots run out, the rest increases `deficit_minutes` (revenue 0 until recovered). Wallet: held −= from_hold, available −= extra (may go negative = overrun). Hold remaining −= from_hold. |
| `release_hold(hold_id, idem)` | Return `minutes_remaining` to available. Status `released` (or `settled` if remaining was 0). |
| `expire_holds()` | Worker every 10 min: release active holds past `expires_at` (crash safety). |
| `check_wallet_invariants()` | Returns orgs violating I1–I3. The nightly job alerts on any rows. |

**Prepaid guarantee:** a call or chunk can only start after `reserve_minutes` succeeds. The only way to go below zero is a call that was *already running* lasting longer than its hold. That overrun becomes a deficit, which blocks new reservations until the next purchase pays it off first.

### Concurrency example
Two campaign chunks for the same org each try to reserve 60 minutes with 100 available. Both call `reserve_minutes` at the same time. The second blocks on the wallet row lock, then sees 40 available and fails with `insufficient_minutes`. Overspending is impossible.

## 3.5 Purchase workflow (manual, Phase 1)

```mermaid
sequenceDiagram
  actor C as Customer (owner/admin)
  participant APP as /app/billing
  participant API
  participant WK as worker
  actor A as Staff (/admin)
  C->>APP: picks plan (sees ₹5,000 + ₹900 GST = ₹5,900)
  APP->>API: POST /purchase-requests {plan_id, note}
  API-->>APP: request + ARMEDIAS bank/UPI details to pay
  API->>WK: enqueue email.purchase_request → staff
  C->>C: pays by UPI / bank transfer
  A->>API: POST /admin/purchases {request_id, payment_method, reference, paid_at, proof}
  API-->>A: purchase (pending)
  A->>API: POST /admin/purchases/:id/confirm   (finance / super_admin)
  API->>API: confirm_purchase() → receipt no. + lot + ledger credit (one transaction)
  API->>WK: receipt.generate (PDF → Storage) · email.minutes_credited → org owners
  C->>APP: balance shows +1,000 minutes, receipt downloadable
```
Staff can also record a purchase **without** a request (a customer paid directly), and record custom minute amounts at a custom rate (e.g. a negotiated deal). The custom rate is visible in the audit log.

## 3.6 Receipts
- The worker job `receipt.generate` renders a PDF (`@react-pdf/renderer`) with: ARMEDIAS legal name, GSTIN, address · receipt number & date · buyer name/address/GSTIN/state · line "Calling Agex AI calling minutes × 1,000 @ ₹5.00" · subtotal · CGST/SGST or IGST · total in figures and words · payment reference.
- Stored in the private Storage bucket `receipts/{org_id}/{purchase_id}.pdf`. Downloads go through the API, which returns a 5-minute signed URL after the permission check.
- ⚖️ Whether this document must be a full **tax invoice** (and e-invoicing thresholds) is a question for your CA. The template is designed so its title and fields can change without schema changes.

## 3.7 Notifications (worker jobs, email)
| Event | Recipients |
|---|---|
| Purchase requested | `platform_settings.support_email` + finance staff |
| Minutes credited | Org owners/admins + `org_settings.notify_emails` |
| Purchase voided | Org owners |
| Low balance (`available ≤ low_balance_minutes`) | Org owners/admins (at most once per 24 h) |
| Wallet invariant violation | super_admins (urgent) |

## 3.8 Stage 3 API endpoints

**Public:**
| GET `/public/plans` | Active public plans with price breakdown (for the pricing page) |
|---|---|

**Customer (`/internal/orgs/:orgId/...`):**
| Method & path | Role | Purpose |
|---|---|---|
| GET `/wallet` | viewer | available, held, deficit, lifetime totals |
| GET `/ledger?cursor&type&from&to` | manager | statement rows |
| GET `/plans` | viewer | plans visible to this org |
| GET · POST `/purchase-requests` | admin | list / create |
| POST `/purchase-requests/:id/cancel` | admin | while open |
| GET `/purchases` · `/purchases/:id` | manager | history |
| GET `/purchases/:id/receipt` | manager | signed URL |

**Admin (`/internal/admin/...`):**
| Method & path | Staff role | Purpose |
|---|---|---|
| GET · POST · PATCH `/plans` | admin+ | manage plans (deactivate instead of delete) |
| GET `/purchase-requests?status=open` | finance, admin+ | queue |
| POST `/purchase-requests/:id/cancel` | finance, admin+ | with reason |
| POST `/purchases` | finance, admin+ | record (pending); proof upload via signed upload URL |
| POST `/purchases/:id/confirm` | finance, super_admin | credit minutes |
| POST `/purchases/:id/void` | finance, super_admin | reason required |
| GET `/purchases?org&status&from&to` | any | list + CSV export |
| GET `/orgs/:id/wallet` · `/orgs/:id/ledger` | any | any org's money view |
| POST `/orgs/:id/adjustments` | finance, super_admin | ±minutes, reason required |
| GET `/billing/summary?from&to` | any | minutes sold, revenue (excl. GST), GST collected (CGST/SGST/IGST), outstanding requests |

All mutating billing endpoints require an `Idempotency-Key` header. It is stored in `app.idempotency_keys (scope, key, request_hash, response, created_at)` for 24 h, so a double-clicked "Confirm" never runs twice.

## 3.9 Web pages (Stage 3)

| Route | Content |
|---|---|
| `/app/billing` | Balance cards (available / on hold / used lifetime), low-balance banner, deficit warning, plan cards with "₹5/min + GST" and full breakdown, "Request purchase" |
| `/app/billing/request/[id]` | Payment instructions (bank/UPI from platform settings, amount ₹5,900, reference to quote), status |
| `/app/billing/history` | Purchases + receipts |
| `/app/billing/ledger` | Statement with filters, CSV |
| `/admin/plans` | Plan table + editor with live price preview |
| `/admin/purchases` | Tabs: Requests (open) · Pending confirmation · Confirmed · Void; record & confirm dialogs |
| `/admin/orgs/[id]` → Billing tab | Wallet, lots, ledger, purchases, "Adjust minutes" dialog (reason required) |
| `/admin/billing` | Summary: revenue, GST, minutes sold, requests waiting |
| `/admin/settings` → Company & payments | GSTIN, state, address, bank/UPI details, receipt prefix, default rate |

## Stage 3 acceptance
- [ ] A plan of 1,000 minutes shows ₹5,000 + ₹900 GST = ₹5,900 everywhere (pricing page, billing, receipt), with the correct CGST/SGST vs IGST split by state.
- [ ] Request → record → confirm credits exactly 1,000 minutes once, **even if confirm is clicked twice or retried** (idempotency).
- [ ] The same payment reference cannot be recorded twice.
- [ ] Voiding is allowed only for pending or fully-unused purchases, and writes a reversing entry.
- [ ] **Concurrency test:** 50 parallel `reserve_minutes` calls never push available below 0, and successful holds sum to ≤ starting balance.
- [ ] **Overrun test:** settling more than held creates a deficit; new reservations fail; the next credit pays off the deficit first, with revenue recorded.
- [ ] **FIFO revenue test:** minutes bought at two different rates are consumed oldest-first, with correct revenue per entry.
- [ ] Invariants I1–I4 hold after a randomized test of 1,000 mixed operations.
- [ ] Ledger rows cannot be updated or deleted by any application role.
- [ ] Receipts are generated and downloadable only by permitted roles.

---

## Open items carried forward
1. ~~Domain~~: ✅ `callingagex.armedias.com` (zone already on Cloudflare).
2. **VPS details**: CPU/RAM/OS and whether another web server already owns ports 80/443.
3. **ARMEDIAS GST details** (GSTIN, state, legal name, bank/UPI) for platform settings and receipts.
4. ⚖️ **CA confirmation**: receipt vs tax invoice format, numbering, and e-invoicing applicability.
5. ⚖️ **Legal calling window** default (Stage 5 enforcement uses `org_settings`).

## Next design iteration
**Stage 4 (Agent Builder + admin setup queue + HumanAwaaz adapter) and Stage 5 (calling engine)**, in the same detail.
