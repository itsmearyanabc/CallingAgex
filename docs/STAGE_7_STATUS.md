# Stage 7 — Admin panel & launch readiness: status

**Date:** 22 Nov 2026 · Design: [DESIGN_STAGES_6-7.md](DESIGN_STAGES_6-7.md) §Stage 7 · Live database: migration `0007_admin_launch` applied. ARMEDIAS tables are unchanged (public 6, interns_portal 8, checked before and after). Calling Agex now has 47 tables in its own schema.

The **software** part of Stage 7 is built. Launch itself still needs the items in "Before go-live" below, most of which only you can do.

## What exists

| Area | Built | Verified by |
|---|---|---|
| Metrics (single source of truth) | `packages/db/src/metrics.ts` computes every KPI from design §7.3: revenue sold, GST split, minutes sold / granted / used, revenue used, provider cost (customer usage + internal calls at the provider rate), margin, answer rate, sign-ups, new paying customers, **pool estimate, liability and coverage, burn rate and days left**. The dashboard, reports, alerts and daily summary all use it. | DB tests compare each KPI with a reference query |
| Admin dashboard `/admin` | Period selector (Today / 7 days / This month / Last month). Alerts strip. KPI cards: revenue, GST, minutes sold/used, margin, paying customers, pool coverage. **Revenue sold vs used** and **minutes per day** charts (30 days), sign-up funnel, top 10 customers, "live now", recent activity. | API tests; charts rendered in the browser |
| ⌘K command palette | Ctrl/⌘+K anywhere in admin: organizations (name, slug, GSTIN, ID), users (email, name, phone), purchases (receipt no., payment reference), calls (phone number, ID), campaigns. | API test (acceptance: org by name, user by email, purchase by receipt, call by number) |
| Sidebar badges | Work waiting: open alerts, support, agent setup, billing review, purchase requests (refreshed every minute). | API test |
| Alerts | Checked **every 5 minutes** by the worker: pool coverage (<1.2× warning, <1.0× critical), pool never recorded, calling paused platform-wide, worker silent, wallet invariant failure, batches stuck > 45 min, provider error rate, overdue setup tasks, purchase requests > 4 h, support > 1 day. Each problem is one alert that **closes itself** when fixed. New or worse alerts go to **Telegram**. The API runs a separate watchdog for "worker silent", because the worker can't report its own death. `/admin/alerts` with history and "I'm on it". | DB + worker tests |
| Daily summary | 09:00 IST to Telegram: yesterday's revenue and GST, minutes, margin, calls and answer rate, sign-ups, pool and coverage, work waiting, critical alerts. | Worker test |
| Provider & pool `/admin/pool` | Record the balance from the provider console (finance/admin; audited), with estimate, owed minutes, coverage, burn rate, days left and history. | API test |
| Reports `/admin/reports` | Revenue & GST by day · **GST register for your CA** (receipt no., buyer, GSTIN, state, taxable value, CGST/SGST/IGST, total, payment method/reference) · usage · margin by organization · liability · weekly customer funnel. Any period or custom dates, totals row, **CSV download**. Finance/admin only. | API test (GST register reconciles to confirmed purchases) |
| Organization page | **Staff notes and tags**: internal only, kept in staff-only tables, audited with before/after. | API test (customer can't see them) |
| Do-not-call list `/admin/suppression` | Platform-wide list: add with a reason, search. | Existing API tests |
| Transcript retention | Nightly job clears transcripts older than each organization's setting (30 days to 3 years). Summaries are kept. | Worker test |
| Legal | **Draft** Terms, Privacy, Acceptable Use and Refund pages at `/legal/*`, linked at sign-up and in the footers. Signed-in users must accept the current versions once. Each acceptance is stored with version, time, IP and browser. Bumping a version in `packages/shared/src/legal.ts` asks everyone again. | API test |
| Security hardening | **Content-Security-Policy** (self + Supabase + Turnstile only), HSTS, frame-ancestors none, X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy. The API sends no CORS headers, so only our own origin can call it. Checked in the browser: sign-in and app pages work with no CSP errors. | Browser check |
| Backups | `infra/scripts/backup-db.sh`: nightly `pg_dump` of **only the `callingagex` schema**, encrypted with `age`, uploaded with `rclone` (e.g. Backblaze B2), keeping 14 daily + 12 monthly. | Not run yet (needs your storage account) |
| Runbooks | `docs/runbooks/`: pool low, provider outage, key rotation, worker down, VPS down, restore (+ quarterly drill), billing dispute, complaint, data requests and breach, bad deploy. | Each step checked against the real screens |

**Totals:** 242 automated tests pass (DB 62, API 90, shared 52, worker 30, providers 8).

## Not built (deliberately)
- **Email**: the daily summary and alerts go to Telegram, which is free and instant. Email copies need an email provider (e.g. Resend or Amazon SES) and are a small addition later.
- **"View as customer"** read-only mode and Kanban for setup tasks: the org page and support inbox already answer most questions. These are listed for after launch.
- `platform_stats_daily` nightly table: at launch scale, live queries are fast and always exact. Add the table when reports get slow.
- **Load test (k6), chaos test and OWASP ZAP scan**: these run against staging, so they wait until staging is deployed.

## Before go-live (your actions)
| # | Item | Why |
|---|---|---|
| 1 | **Lawyer reviews the four legal drafts** and fills the [bracketed] details (legal entity, address, GSTIN, grievance officer, refund window). Then remove the "Draft" banner in `apps/web/src/app/legal/[doc]/page.tsx`. | DPDP / consumer law |
| 2 | **Telegram bot**: create one with @BotFather, send it a message, and give me the token and chat ID (they go in the API and worker env files). | Alerts reach your phone |
| 3 | **Backups**: create a Backblaze B2 (or Google Drive) bucket, install `age`, `rclone` and `postgresql-client` on the VPS, keep the age **private** key off the VPS, add the cron line, then do the **restore drill** ([runbooks/restore.md](runbooks/restore.md)). | Data safety |
| 4 | **Supabase Pro** for the ARMEDIAS project (daily backups, no pausing). | Design §7.10-A |
| 5 | **Rotate every secret used in development**: DB password, Supabase secret key, admin password, and later the HumanAwaaz key. | Security |
| 6 | **2FA** on your admin account, **Cloudflare Access** on staging, and an **uptime monitor** on `/api/ready?worker=1`. | Security / monitoring |
| 7 | **HumanAwaaz**: API key in the worker env, written white-label permission, and pool topped up to at least 2× the expected first month. Then record the balance in Admin → Provider & pool. | Calling |
| 8 | **Platform settings**: GSTIN, bank/UPI details, receipt prefix; create the first plans. | Receipts |
| 9 | **Pilot**: 2–3 friendly customers for 2 weeks (exit criteria in design §7.10-G). | Proof |
