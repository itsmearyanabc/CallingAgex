# Calling Agex — System & Technical Architecture (v2)

**Status:** Draft for iteration. No code yet. · **Date:** 22 Nov 2026
**Supersedes:** the IVR, pricing-agnostic billing and frontend sections of `ARCHITECTURE_PLAN.md`. The HumanAwaaz audit in v1 §1 is still valid and is the factual base for this document.

### What changed from v1
| Topic | v1 | v2 decision (from you) |
|---|---|---|
| Scope | AI + IVR | **AI calling only.** IVR is parked. |
| Selling price | undecided | **₹5 per minute** (starting price; plans can vary) |
| Payment model | undecided | **Prepaid only.** Customers buy minutes first. No postpaid, ever. |
| Payments | manual | **Deferred.** Admin adds minutes after offline payment; gateway in Stage 10 |
| GST | — | **₹5/min + 18% GST**: 1,000 min = ₹5,000 + ₹900 = ₹5,900 |
| Minute expiry | — | **Never expires** |
| Agent setup | Studio by staff | **Customer builds the agent in our panel**; staff mirror it in Studio behind the scenes |
| Plans | placeholder | **Multiple plans** that decide minutes, rate and features |
| Sign-up | invite-led | **Public self sign-up and login** |
| White-label | Calling Agex brand only | **Resellers can white-label Calling Agex**, and our **public API + docs never reveal HumanAwaaz** |
| Edge | Caddy only | **Cloudflare** in front (security, DDoS, bot protection), plus **SEO-ready public site** |
| Admin | staff area | **`/admin` with email + password**: full reports, all users, everything |

---

## 1. High-level architecture

```mermaid
flowchart TB
  U[Customers / Resellers / Their clients] --> CF
  DEV[Developers using our API] --> CF
  ADMINU[ARMEDIAS staff] --> CF

  subgraph CF[Cloudflare — free plan]
    DNS[DNS + proxy, hides VPS IP]
    WAF[WAF managed rules + rate-limit rule]
    BOT[Bot Fight Mode + Turnstile on auth forms]
    ACC[Cloudflare Access on /admin — optional 2nd gate]
    SAAS[Cloudflare for SaaS — reseller custom domains, phase 2]
  end

  CF --> PROXY

  subgraph VPS[Hostinger VPS — Docker Compose]
    PROXY[Caddy / Nginx<br/>Cloudflare Origin Cert, accepts only Cloudflare IPs]
    WEB[web — Next.js<br/>public site SSG/SEO · /app · /admin · /docs]
    API[api — Fastify TypeScript<br/>/internal for dashboard · /v1 public API · /webhooks]
    WRK[worker — same codebase<br/>dispatch, polling, settlement, emails, reports]
  end

  PROXY --> WEB
  PROXY --> API
  WEB --> API

  subgraph SB[Supabase Pro — Mumbai region]
    AUTH[Auth: email+password, email verify, Google optional, MFA]
    DB[(Postgres + RLS<br/>ledger · pg-boss queue)]
    STO[(Storage: CSVs, invoices, exports)]
  end

  API --> DB
  API --> AUTH
  WRK --> DB
  WEB --> AUTH

  WRK -->|master key, never leaves worker| HA[HumanAwaaz API]
  API -->|create orders| RZP[Razorpay]
  RZP -->|signed webhooks| CF
  WRK --> MAIL[Transactional email<br/>Resend / Brevo free tier]
```

### Why this shape
- **Three containers, one codebase.** `web` (Next.js), `api` (Fastify) and `worker` share TypeScript types and DB code. This is still a monolith; it's just split into processes.
- **Next.js for the web layer:** the public marketing pages are statically generated for SEO, and the same app serves the logged-in dashboard (`/app`), the admin panel (`/admin`) and API docs (`/docs`). One frontend project is easier for AI coding agents to work in.
- **A separate Fastify API**, because a **public, versioned API (`/v1`)** for customers and white-label partners needs a stable contract, API-key auth and OpenAPI docs. Keeping it outside Next.js keeps it clean and independently rate-limited.
- **The worker is the only process holding the HumanAwaaz key.** This is required anyway, because the provider has no webhooks and must be polled.

---

## 2. Domains & URL map

> **Decided 22 Nov 2026:** use **`callingagex.armedias.com`**. armedias.com is already on Cloudflare, so the constraint below doesn't apply. The API is served at **`callingagex.armedias.com/api/*`**, not on a separate `api.` host, because free SSL only covers one subdomain level. The final URL map is in [DESIGN_STAGES_1-3.md](DESIGN_STAGES_1-3.md) under "Domain decision". The table below is kept for history.

⚠️ **Cloudflare constraint:** on the free plan, Cloudflare must manage the **whole `armedias.com` zone** (you switch its nameservers to Cloudflare). Proxying only a subdomain (a "partial/CNAME setup") requires the Business plan. Two options:

| Option | How | Pros / cons |
|---|---|---|
| **A. Move armedias.com DNS to Cloudflare** | Change nameservers at your registrar; recreate existing records | Free; keeps `callingagex.armedias.com`. All ARMEDIAS DNS moves to Cloudflare. |
| **B. Buy a dedicated domain** (e.g. `callingagex.com` / `.in`) 💡 recommended | Put that domain on Cloudflare | Better for SEO and brand; cleaner for white-label and API (`api.callingagex.com`); ~₹800–1,200/yr |

Proposed URL map (shown for the dedicated-domain option; it works the same under `callingagex.armedias.com`):

| URL | Served by | Notes |
|---|---|---|
| `callingagex.com/` `/pricing` `/features` `/use-cases/*` `/blog/*` `/contact` | web (SSG) | SEO pages, sitemap.xml, robots.txt, OG tags, JSON-LD |
| `/signup` `/login` `/forgot-password` `/verify-email` | web | Turnstile-protected |
| `/app/*` | web (client) | Customer dashboard, `noindex` |
| `/admin` → `/admin/login` | web | Staff only, `noindex`, Cloudflare Access optional |
| `/docs` | web (static OpenAPI renderer, e.g. Scalar/Redoc) | Public API docs, **Calling Agex branded only** |
| `api.callingagex.com/v1/*` | api | Public API (API keys) |
| `api.callingagex.com/internal/*` | api | Dashboard API (Supabase JWT) |
| `api.callingagex.com/webhooks/razorpay` | api | Signature-verified |
| `status.callingagex.com` | Uptime Kuma (optional) | |
| `app.<reseller-domain>` | web via Cloudflare for SaaS | Phase 2 white-label custom domains |

---

## 3. Cloudflare security setup (free plan)

| Control | Setting |
|---|---|
| SSL | **Full (strict)** with a Cloudflare Origin Certificate on the VPS; Always Use HTTPS; HSTS; minimum TLS 1.2 |
| Hide origin | VPS firewall (UFW) allows 80/443 **only from Cloudflare IP ranges**; SSH on a non-default port with keys only. Don't leak the IP via email headers or an old A record. |
| WAF | Free managed ruleset ON; custom rules: block non-IN/known-bad ASNs on `/admin` (optional), challenge on `/login` and `/signup` bursts |
| Rate limiting | Free plan gives 1 rule, so use it on `/login` and the auth endpoints. Our API also enforces its own per-key and per-IP limits. |
| Bots | Bot Fight Mode ON (disable on `/v1` and `/webhooks`, which are machine traffic); **Turnstile** on signup, login and password reset (Supabase Auth supports Turnstile natively) |
| `/admin` | **Cloudflare Access (Zero Trust free, ≤50 users)**: staff must pass an email OTP *before* even seeing the admin login. 💡 Strongly recommended on top of email + password + MFA. |
| Caching | Cache static assets and SSG pages; **bypass cache** for `/app`, `/admin` and the `api.` host |
| Webhooks | Razorpay IPs not challenged; signature verification is the real security |
| DDoS | Automatic on all plans |

---

## 4. Tenancy model (now with white-label resellers)

```mermaid
flowchart TD
  P[Platform — ARMEDIAS / Calling Agex<br/>staff + /admin]
  P --> D1[Direct customer org<br/>buys plans from us]
  P --> R1[Reseller org — white-label partner<br/>buys minutes wholesale from us]
  R1 --> C1[Reseller's client org]
  R1 --> C2[Reseller's client org]
```

- **`organizations.type`**: `direct | reseller | reseller_client`, plus `parent_org_id` (set for reseller clients).
- **A reseller** gets branding (name, logo, colours, support email, custom domain in phase 2), a **wholesale minute wallet**, and can **create client orgs and allocate minutes** to them from that wallet. Reseller clients see only the reseller's brand, never "Calling Agex" or "HumanAwaaz".
- **Money between a reseller and their clients stays off-platform in phase 1.** The reseller charges their clients however they like; on our platform they just transfer minutes. (Collecting payments on a reseller's behalf needs Razorpay Route / marketplace KYC. That is phase 3, if ever.)
- **RLS:** a reseller admin can read their client orgs (`parent_org_id = reseller`), but clients can never read siblings or the parent. Platform staff bypass via the service role, and only inside admin APIs.
- **Agents are still owned by exactly one org** (provider constraint: one dispatch per agent; calls are listed per agent).

💡 **Phasing:** build the `type`/`parent_org_id` columns and RLS from day one (cheap now, painful to retrofit). Ship the reseller *UI* (branding, client management, minute transfer) after the direct-customer MVP is stable.

---

## 5. White-label & provider concealment rules

The goal is that nothing a customer, reseller or API user can see reveals HumanAwaaz.

| Leak vector | Rule |
|---|---|
| API responses | Our own resource model and IDs (`agt_…`, `call_…`, `cmp_…`). Never return provider IDs, URLs or raw payloads. `calls.raw` stays internal. |
| Errors | Provider errors map to **our** error codes (`insufficient_minutes`, `agent_not_live`, `service_unavailable`). No provider messages pass through. |
| Provider `no_minutes` (402) | Means *our pool* is empty. The customer sees `service_unavailable`, and staff get an urgent alert. |
| Docs | Written from our OpenAPI spec; generic wording ("AI voice engine"). |
| Agent setup | Agent names and languages are shown; provider Studio links never are. |
| Transcripts / summaries | Fine to show. Check the provider doesn't inject its brand in summaries (❓ test). |
| Caller ID | The number the call comes from is the provider's. ❓ Ask HumanAwaaz whether numbers are dedicated per agent and how they're registered (also a TRAI matter). |
| HTTP headers, emails, invoices | Our brand only. Server headers stripped by the proxy. |
| Contract | ❓ **Get written permission from HumanAwaaz to resell and white-label**, and check their terms on non-disclosure. |

---

## 6. Plans, prepaid minutes & payments

### 6.1 Concepts
- **Minute wallet** (not a rupee wallet). The customer buys minutes; calls consume minutes. This matches "the user has to add minutes first" and makes plans with different per-minute rates trivial.
- **Billing unit = per minute, rounded up per answered call**, the same rule as the provider. Our cost and revenue units then match 1:1. No-answer, busy and failed calls consume 0 minutes (the same as our cost).
- **Every minute lot remembers what was paid for it**, so revenue, margin and refunds are exact even when the customer bought on different plans.

### 6.2 Plans (configurable from `/admin`, no code change)
`plans`: `code, name, price_paise, minutes, effective_rate_paise (e.g. 500 = ₹5), validity_days (null = no expiry), features jsonb {max_agents, max_concurrent_campaigns, api_access, white_label, priority_support}, visibility (public | reseller | hidden), is_active, sort_order`.

Example only (your call): Starter, Growth, Business, Reseller wholesale. Prices and minutes are set in admin.

**The active plan's features** come from the customer's most recent purchase. 💡 A simple rule: features of the highest active plan bought within its validity.

> **Phase 1 (until Stage 10):** customers pay offline; an admin records the purchase (reference, subtotal, GST, total) and minutes are credited. Minutes never expire, so `minute_lots.expires_at` is always null and `validity_days` is dropped. See [ROADMAP_STEPS.md](ROADMAP_STEPS.md).

### 6.3 Payment flow: DEFERRED to Stage 10 (Razorpay recommended: UPI, cards, netbanking, wallets; Indian GST invoicing; good webhooks. Cashfree is the fallback.)

```mermaid
sequenceDiagram
  participant C as Customer (/app/billing)
  participant API
  participant RZ as Razorpay
  participant DB as Postgres
  C->>API: POST /internal/billing/orders {plan_id}
  API->>DB: insert payment (status=created, amount from DB plan — never from client)
  API->>RZ: create order (amount, receipt=payment.id)
  RZ-->>API: order_id
  API-->>C: order_id + key_id
  C->>RZ: Checkout (UPI/card)
  RZ-->>C: payment_id + signature
  C->>API: POST /internal/billing/verify (optimistic UI only)
  RZ->>API: webhook payment.captured (signed)
  API->>API: verify HMAC signature
  API->>DB: one transaction: payment=captured, insert minute_lot, ledger CREDIT (idempotency_key = rzp:payment_id), invoice number
  API-->>C: wallet updated (poll / realtime)
```

Rules:
- **Minutes are credited only by the verified webhook**, never by the client callback. The callback just shows "processing".
- Idempotent on the Razorpay `payment_id`, so duplicate webhooks never double-credit.
- **Amounts come from the DB plan**, so a tampered client can't change the price.
- **GST:** decide whether ₹5 is inclusive or exclusive of 18% GST (❓). Invoices are generated with a GSTIN if the customer provides one; invoice numbers are sequential per financial year.
- Refunds: admin-only. Refunds debit the unused minutes of that lot (a reversing ledger entry) and call the Razorpay refund API.
- A nightly job reconciles Razorpay settlements against captured payments.

### 6.4 Ledger & reservations (carried from v1, now in minutes)
- `minute_lots`: `org_id, source (purchase | admin_grant | reseller_transfer | refund_reversal), minutes_total, minutes_remaining, price_paise_per_minute, expires_at, payment_id`.
- `ledger_entries` (immutable): `org_id, type (credit | usage | hold | release | transfer_in | transfer_out | adjustment | expiry | refund), minutes (signed), lot_id, call_id, campaign_id, revenue_paise, cost_paise, idempotency_key UNIQUE`.
- `wallets`: cached `available_minutes`, `held_minutes`, kept in sync in the same transaction.
- **Before dialing:** `reserve_minutes(org, chunk)` locks the wallet row, checks `available ≥ estimate`, and holds. Usage consumes **FIFO from the soonest-expiring lot**. Settlement is idempotent per call. Low balance triggers the auto-stop of dispatch (see v1 §8.2).
- **Small overrun:** a call already in progress can finish past zero. The org goes slightly negative and **must top up before the next campaign**. Still prepaid; the deficit is just recovered from the next purchase.

### 6.5 Platform pool (critical with prepaid sales)
Every minute a customer has bought but not used is a **liability**: we owe service, so the HumanAwaaz pool must cover it.
- The admin dashboard shows **"Sold-but-unused customer minutes" vs "Estimated HumanAwaaz pool"**, with an alert when pool < liability × safety factor (e.g. 1.2).
- 💡 Keep the provider pool ahead of sales. Since the provider recharge is manual, this is an operations SLA.

---

## 7. Authentication

| Area | Customer | Admin (`/admin`) |
|---|---|---|
| Method | Supabase Auth: email + password, email verification required; Google sign-in optional | Same Supabase Auth, **separate login page** `/admin/login` with email + password |
| Sign-up | Public, Turnstile, verified email before buying or calling | **No sign-up.** Staff accounts are created only by a super-admin (or by seed script for the first one). |
| MFA | Optional (TOTP), recommended for owners | **Mandatory TOTP** after password. Your requirement of email + password is kept; MFA is added on top. |
| Extra gate | — | Cloudflare Access email OTP in front of `/admin/*` (recommended) |
| Authorization | Org roles: owner, admin, manager, member, viewer | `platform_staff` table: `super_admin`, `admin`, `support` (read-only + notes), `finance` (payments/refunds) |
| Sessions | Supabase JWT (short-lived) + refresh | Shorter idle timeout (30 min); every action audited |
| Protection | Lockout/backoff on failed attempts, password strength check, breach check (Supabase leaked-password protection) | Same, plus optional IP allow-list |

The API checks `platform_staff` membership server-side on every `/internal/admin/*` route. Hiding the route in the UI is not security.

---

## 8. Admin panel (`/admin`): functional map

Layout follows the common SaaS-admin pattern (inspired by Stripe, Vercel and shadcn/ui admin dashboards): **left sidebar navigation, top bar with global search (user email / phone / org / payment ID), KPI cards, then charts, then data tables with filters and export.**

| Section | What staff see / do |
|---|---|
| **Overview** | KPIs: revenue (today/MTD), minutes sold, minutes consumed, gross margin (revenue − ₹2.50 × minutes), active customers, new sign-ups, live campaigns, answer rate. Charts: revenue & minutes per day, sign-up funnel (signed up → verified → paid → first call). Alerts: provider pool low, failed payments, stuck campaigns, worker down. |
| **Users & Orgs** | Searchable tables of all users and orgs (type, plan, wallet, total paid, status, last active). Org detail: members, wallet & lots, ledger, payments, invoices, agents, campaigns, calls, audit trail, internal notes. Actions: suspend/unsuspend, grant/deduct minutes (reason required), reset MFA, resend verification. |
| **Agent requests & Agents** | Queue of "Set up my agent" requests (business info, script, language, voice). Staff build in HumanAwaaz Studio, then **link** the external agent to the org. All-agents list with live/paused state and the owning org. |
| **Campaigns & Calls** | Platform-wide live campaigns (pause/stop any), call search, transcript view (access audited) |
| **Payments** | All Razorpay payments, statuses, refunds, failed/abandoned checkouts, settlement reconciliation, invoice download |
| **Plans** | Create/edit/disable plans, features, visibility, ordering |
| **Resellers** (phase 2) | Reseller list, wholesale wallet, their clients, branding/domain status |
| **Reports** | Revenue, usage, margin by plan/org/day, top customers, churn (no purchase in N days), minutes liability. CSV export; scheduled email report (daily summary to you). |
| **Provider & System** | HumanAwaaz pool (manual balance entries + estimated burn), reconciliation (our minutes vs provider), queue depth, poller health, error rates, last deploy |
| **Compliance** | Opt-out/complaint list, org DLT declarations, data deletion requests |
| **Staff & Audit** | Staff accounts and roles, full audit log (who did what, before/after) |
| **Settings** | Global calling window defaults, low-balance thresholds, maintenance banner, email templates |

---

## 9. Public API & docs (white-label)

- **Auth:** `Authorization: Bearer cak_live_…` keys, created in `/app/developers` (a plan feature `api_access`). Stored as SHA-256 hash + prefix; shown once; scopes (`calls:write`, `calls:read`, `agents:read`).
- **v1 resources (draft, mapped to what the provider can actually do):**
  - `GET /v1/agents`, `GET /v1/agents/{id}`
  - `POST /v1/calls`: single call to one number (mapped to provider test-call; ❓ the provider returns no call_id, so we return our `call_id` in `queued` state and match it later)
  - `POST /v1/campaigns` (agent + numbers), `GET /v1/campaigns/{id}`, `POST /v1/campaigns/{id}/stop`
  - `GET /v1/calls` (cursor pagination, filters), `GET /v1/calls/{id}` (status, duration, billed minutes, transcript, summary)
  - `GET /v1/balance` (available/held minutes)
  - **Outbound webhooks** (our own, HMAC-signed): `call.completed`, `campaign.completed`, `balance.low`. This is something the provider lacks and we add value on top.
- **Standards:** `Idempotency-Key` header on POSTs, consistent error envelope `{error:{code,message,request_id}}`, per-key rate limits returned in headers, versioned under `/v1`.
- **Docs:** OpenAPI 3.1 generated from our zod schemas and rendered at `/docs` with code samples (curl, Node, Python). Resellers get the same docs under their brand in phase 2.

---

## 10. SEO plan (public site)

- Next.js static generation; sub-1s load via Cloudflare cache; Core Web Vitals budget in CI (Lighthouse).
- Pages: home, pricing, features, use-cases (lead qualification, reminders, collections, support), Hindi/Hinglish landing pages, blog, comparison pages, docs (indexable), contact.
- Technical: `sitemap.xml`, `robots.txt` (disallow `/app`, `/admin`), canonical URLs, OG/Twitter cards, JSON-LD (`Organization`, `SoftwareApplication`, `FAQPage`, `Product` with offers), `hreflang` if Hindi pages ship.
- Google Search Console + Bing Webmaster; privacy-friendly analytics (self-hosted Umami, free) or GA4.
- A dedicated domain (§2 option B) helps here.

---

## 11. Core data model changes vs v1 (summary)

**Added:** `plans`, `minute_lots`, `payments`, `invoices`, `agent_requests`, `platform_staff`, `api_keys`, `outbound_webhooks`, `webhook_deliveries`, `org_branding` (reseller), `org_relationships` via `organizations.parent_org_id`, `reports_daily` (materialized).
**Changed:** `wallets` and `ledger_entries` now count **minutes** and carry `revenue_paise` + `cost_paise`; `organizations` gains `type`, `parent_org_id`, `status`, `gstin`, `plan_features` cache.
**Removed for now:** all IVR tables, `provider_accounts.unit = call`.
Full column-level schema will be regenerated as the next iteration once you approve this shape.

---

## 12. Updated build order (AI-only MVP)

> Superseded by the detailed, prioritised **[ROADMAP_STEPS.md](ROADMAP_STEPS.md)**. The list below is kept for history.

1. **Foundation:** repo (make it private), Docker, CI/CD, Cloudflare + domain, VPS hardening, Supabase projects
2. **Auth:** customer sign-up/login with Turnstile + email verify; `/admin/login` with MFA; orgs, roles, RLS (with reseller columns)
3. **Billing core:** plans, minute lots, ledger, reservations, Razorpay orders + webhook, invoices
4. **Provider layer:** HumanAwaaz adapter, poller, agent requests and linking in admin
5. **Contacts & campaigns:** import, suppression, chunked dispatch, settlement, auto-stop
6. **Customer dashboard:** overview, agents, campaigns, calls/transcripts, billing, team, settings
7. **Admin panel:** overview KPIs, users/orgs, payments, plans, pool, reports, audit
8. **Public API v1 + docs + outbound webhooks**
9. **SEO site** (can run in parallel from step 2)
10. **Hardening & launch:** backups, monitoring, load test, pilot customers
11. **Phase 2:** reseller UI, branding and custom domains (Cloudflare for SaaS), more plans/features

---

## 13. Decisions needed from you (next iteration)

**Resolved 22 Nov 2026:**
- GST is exclusive (₹5 + 18%).
- Minutes never expire.
- Agents are built in our panel.
- Payment gateway deferred.

**Still open:** #1 domain, #4 white-label timing (planned as Stage 11).

1. **Domain:** move `armedias.com` DNS to Cloudflare, or buy a dedicated domain? (💡 dedicated)
2. **GST:** is ₹5/min **inclusive** or **exclusive** of 18% GST?
3. **Minute expiry:** do purchased minutes expire (e.g. by plan validity), or never?
4. **White-label timing:** resellers in the first launch, or right after the direct-customer MVP? (💡 right after; data model ready from day one)
5. **Agent onboarding:** OK that a new customer submits an "agent request" and your team builds it in Studio (the provider has no agent API)?
6. **Payment gateway:** Razorpay OK? (needs your business KYC: PAN, GST, bank account)

Still pending from v1: the HumanAwaaz questions (especially **reseller/white-label permission**, **caller-ID number series / DLT**, **per-call variables**, **rate limits**) and the TRAI/DPDP legal check.
