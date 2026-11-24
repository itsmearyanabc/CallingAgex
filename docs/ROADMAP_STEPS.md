# Calling Agex — Step-by-Step Build Roadmap

**Date:** 22 Nov 2026 · **Scope:** AI calling only · **Companion to:** [SYSTEM_ARCHITECTURE_V2.md](SYSTEM_ARCHITECTURE_V2.md)

## Decisions locked in
| Topic | Decision |
|---|---|
| Price shown | **₹5 per minute + 18% GST** (GST added at checkout) |
| Plan maths | `subtotal = minutes × ₹5`, `GST = 18% of subtotal`, `total = subtotal + GST`. Example: **1,000 min → ₹5,000 + ₹900 GST = ₹5,900**. A 100-minute plan is ₹500 + ₹90 = ₹590. |
| Prepaid | Minutes must be in the wallet before any call. Never postpaid. |
| Expiry | **Purchased minutes never expire.** They only go down when used. |
| Agent setup | **Customers create and edit agents only in the Calling Agex panel.** They never see HumanAwaaz. |
| Payment gateway | **Deferred.** Until then, customers pay offline (bank transfer/UPI) and an admin adds minutes from `/admin`. |
| IVR | Parked |

### How "agent setup in our panel" works with HumanAwaaz's API
HumanAwaaz's API **cannot create or edit agents** (verified: read-only agent endpoints). So:
1. The customer builds the agent in **our** Agent Builder (name, language, voice, greeting, script, goals, fields to capture, AI disclosure line).
2. Saving it creates an **agent version** with status `pending_setup`.
3. ARMEDIAS staff see it in the `/admin` setup queue, recreate it in HumanAwaaz Studio, and paste the external agent ID back into `/admin`. The status becomes `live`.
4. Every later edit by the customer creates a new version (`pending_update`). The previous live version keeps calling until staff push the update.
5. If HumanAwaaz ever adds agent APIs, step 3 becomes automatic and nothing changes for the customer.

The customer sees "Your agent is being set up (usually within X hours)", never the provider.

### Ledger rules for GST
- **Minutes credited = minutes in the plan.** GST is never converted into minutes.
- Each purchase records `subtotal_paise`, `gst_paise`, `total_paise`, plus a GST type (CGST+SGST if the customer is in your state, IGST if not; confirm with your CA).
- Revenue reports use the subtotal (excl. GST). GST is tracked separately for filing.

---

## Priority stages

Each step is small enough to build, review and test on its own. **Don't start a step until the previous step's "Done when" is true.** Stages 0–7 are the **launch MVP**. Stages 8–12 come after launch.

### Stage 0 — Preparation (no code) · Priority: now
| # | Step | Done when |
|---|---|---|
| 0.1 | Make GitHub repo `CallingAgex` **private** | Repo shows Private |
| 0.2 | ✅ Domain: `callingagex.armedias.com` (armedias.com already on Cloudflare) | Done. Add DNS records in Stage 1.6. |
| 0.3 | Send HumanAwaaz the open questions (white-label permission, caller-ID series/DLT, rate limits, per-call variables, retry policy, `/bootstrap` & `/sync`) | Written answers received |
| 0.4 | ✅ VPS audited: 1 vCPU, 3.8 GB RAM, 38 GB free, nginx 1.28 on 80/443, Docker 29.8, Node 22, UFW active. Fit and security fixes S1–S5 are in [DESIGN_STAGES_1-3.md §1.3a](DESIGN_STAGES_1-3.md). | Done |
| 0.5 | ✅ Decided: use the **existing ARMEDIAS Supabase project**, isolated in the `callingagex` schemas with a dedicated `callingagex_app` role (see DESIGN_STAGES_1-3, "Shared database decision"). ✅ **Done 22 Nov 2026:**
- Bootstrap applied (additive only; ARMEDIAS tables unchanged).
- Migration 0001 applied.
- Isolation verified on the live database: `callingagex_app` is denied on every `public`, `interns_portal` and `auth` table.
- The local API and worker ran against it, and readiness returned 200. | Done |
| 0.6 | Legal check: TRAI/DLT role, DPDP processor terms, T&Cs/privacy policy draft | Counsel's note received (can run in parallel up to Stage 7) |

### Stage 1 — Foundation · Priority: P0
| # | Step | Done when |
|---|---|---|
| 1.1 | Monorepo skeleton: `apps/web` (Next.js), `apps/api` (Fastify), `apps/worker`, `packages/db`, `packages/shared` | `pnpm dev` runs all three locally |
| 1.2 | Tooling: TypeScript strict, ESLint, Prettier, Vitest, env validation with zod, `.env.example` | Lint, typecheck and tests pass |
| 1.3 | DB migrations workflow with Supabase CLI (local Supabase in Docker) | A migration applies locally and to dev |
| 1.4 | CI on GitHub Actions: lint, typecheck, tests on every PR | Green check on a PR |
| 1.5 | VPS hardening: non-root user, SSH keys only, UFW, fail2ban, auto security updates, Docker installed | Checklist ticked; root SSH disabled |
| 1.6 | Docker Compose + reverse proxy (Caddy, or the existing Nginx) with Cloudflare Origin Certificate; firewall allows only Cloudflare IPs | `https://<domain>` serves a placeholder through Cloudflare, SSL Full (strict) |
| 1.7 | CD: build images → GHCR → SSH deploy on merge to `main` (staging), manual approval for prod | A merge deploys automatically |
| 1.8 | Logging (pino, PII redaction) + Uptime Kuma health checks | `/health` monitored; alert reaches your email/WhatsApp |

### Stage 2 — Accounts & access · Priority: P0 · ✅ built 22 Nov 2026 (see [STAGE_2_STATUS.md](STAGE_2_STATUS.md); 2.6 Cloudflare Access + Turnstile pending manual setup)
| # | Step | Done when |
|---|---|---|
| 2.1 | Base schema: `organizations` (with `type`, `parent_org_id` for future resellers), `profiles`, `org_members`, `org_settings`, `audit_logs` + RLS on all tables | RLS isolation tests pass (user A cannot touch org B) |
| 2.2 | Customer sign-up / login / email verification / forgot password (Supabase Auth + Cloudflare Turnstile) | A new user can register, verify and log in; bots are challenged |
| 2.3 | Auto-create an organization on first login + basic onboarding form (business name, industry, state, GSTIN optional) | A new user lands in `/app` with their own org |
| 2.4 | Team: invite members, roles (owner/admin/manager/member/viewer), remove member, last-owner protection | Role matrix tests pass |
| 2.5 | Admin auth: `platform_staff` table, `/admin/login` (email + password), mandatory TOTP MFA, no public sign-up, seed script for the first super-admin | Only staff reach `/admin`; non-staff get 404 |
| 2.6 | Cloudflare Access in front of `/admin/*` (recommended), WAF + rate-limit rule on auth | Admin page requires an email OTP before the login page |
| 2.7 | Audit logging middleware for every staff action and sensitive customer action | Actions appear in `audit_logs` with before/after |

### Stage 3 — Minutes wallet & plans (manual top-up) · Priority: P0 · ✅ built 22 Nov 2026 (see [STAGE_3_STATUS.md](STAGE_3_STATUS.md))
| # | Step | Done when |
|---|---|---|
| 3.1 | `plans` table + admin CRUD (name, minutes, rate ₹5 default, GST 18%, features, visibility, active) | Admin creates "1,000 minutes" plan; panel shows ₹5,000 + ₹900 = ₹5,900 |
| 3.2 | Ledger core: `wallets`, `minute_lots`, `ledger_entries` (immutable, idempotency key), DB functions `credit_minutes`, `reserve_minutes`, `settle_call`, `release_hold` | Concurrency test: 50 parallel reservations never overspend; duplicate settle is a no-op |
| 3.3 | `purchases` record (offline payment): org, plan, minutes, subtotal, GST, total, payment reference (UTR/UPI ref), proof upload, recorded_by | Admin records a purchase, which credits the minutes |
| 3.4 | Admin "Add minutes" screen (from plan or custom), plus "Adjust" with mandatory reason (grants, corrections) | Wallet and ledger update; audit entry written |
| 3.5 | Customer Billing page: balance (available/held/used), ledger history, plan catalogue with GST breakdown, **"Request purchase"** button (notifies admin with your bank/UPI details shown) | Customer can request; admin gets the request in a queue |
| 3.6 | Simple proforma/receipt PDF per purchase (full GST invoice format confirmed with your CA) | PDF downloadable by customer and admin |

### Stage 4 — Agents (built in our panel) · Priority: P0 · ✅ built 22 Nov 2026 (see [STAGE_4_STATUS.md](STAGE_4_STATUS.md); real provider key pending)
| # | Step | Done when |
|---|---|---|
| 4.1 | Agent Builder UI + `agents` and `agent_versions` tables (name, language: English/Hindi/Hinglish, voice: male/female, greeting, script/instructions, goals, fields to capture, FAQ/knowledge text, AI-disclosure line) | Customer saves an agent → `pending_setup` |
| 4.2 | Admin agent-setup queue: view full config, copy-friendly layout, mark in progress, **link HumanAwaaz agent ID**, mark live / reject with note | Linking validates the ID via the HumanAwaaz API and rejects IDs already linked to another org |
| 4.3 | HumanAwaaz adapter (read side): HTTP client with timeouts/retries, `listAgents`, `getAgent`, error mapping to our codes, no provider names anywhere in customer-facing output | Contract tests pass on recorded fixtures |
| 4.4 | Agent state sync job (live/paused/draft) every few minutes | A paused agent in Studio shows "Paused" in our panel and blocks calls |
| 4.5 | Versioned edits: customer edit → `pending_update`; old version stays live until staff confirm | Edit flow works without downtime |
| 4.6 | Test call from our panel (one number, rate-limited, uses a minimal minute hold) | Call rings, appears in history, minutes deducted if answered |

### Stage 5 — Calling engine · Priority: P0 · ✅ built 22 Nov 2026 (see [STAGE_5_STATUS.md](STAGE_5_STATUS.md); real provider key pending)
| # | Step | Done when |
|---|---|---|
| 5.1 | Contacts: CSV/Excel import (streamed), E.164 normalisation (+91 server-side), dedupe, lists, validation report | 10,000-row file imports with an accurate report |
| 5.2 | Suppression & consent: opt-out list (org + platform), consent fields, calling window per org (IST) | Suppressed numbers are always skipped |
| 5.3 | Campaign create: agent + list + schedule + window, estimate in minutes, compliance confirmation | Estimate shown; launch blocked if not enough minutes |
| 5.4 | Job queue (pg-boss) + per-agent single dispatcher + chunking + minute reservation per chunk | Only one batch per agent ever runs; holds created before each batch |
| 5.5 | Poller: dispatch status + call ingest (cursor pages), matching calls to recipients, late-transcript sweep | Every recipient ends in a final state |
| 5.6 | Settlement: answered → `ceil(seconds/60)` minutes debited, others free; idempotent; release leftovers | Ledger total = sum of billed minutes in a test campaign |
| 5.7 | Safety: auto-stop at low balance, pause/stop by customer, platform pool guard (stop new batches if HumanAwaaz pool is low), circuit breaker on provider errors | All four scenarios pass with the fake provider |
| 5.8 | Fake HumanAwaaz provider for tests (delays, busy/no-answer, 402, `error`, balance-zero `done`) | Full campaign test suite runs in CI without real calls |

### Stage 6 — Customer dashboard · Priority: P0 · ✅ built 22 Nov 2026 (see [STAGE_6_STATUS.md](STAGE_6_STATUS.md); email notifications wait for the email provider)
| # | Step | Done when |
|---|---|---|
| 6.1 | App shell: sidebar navigation, org switcher, notifications, empty states | Navigation works on desktop and mobile |
| 6.2 | Dashboard overview: balance, calls today, answer rate, minutes used, active campaigns, alerts | Numbers match the database |
| 6.3 | Campaigns list + live progress + pause/stop | Progress updates within ~10 s |
| 6.4 | Call history (filters, CSV export) + call details + transcript & summary viewer | Export of 5,000 calls works (async job) |
| 6.5 | Basic analytics: outcomes, minutes per day, by campaign/agent | Charts correct for test data |
| 6.6 | Settings: org profile, GSTIN, calling window, data retention, compliance acknowledgements | Saved and enforced |

### Stage 7 — Admin panel & launch readiness · Priority: P0 · ✅ software built 22 Nov 2026 (see [STAGE_7_STATUS.md](STAGE_7_STATUS.md); go-live items are yours: legal review, Telegram, backups, secrets, pilot)
| # | Step | Done when |
|---|---|---|
| 7.1 | Admin overview: revenue (excl. GST), GST collected, minutes sold/used/unused (liability), margin (₹5 − ₹2.50 per min), sign-ups, active customers, live campaigns | KPIs match ledger totals |
| 7.2 | Users & orgs: search, detail (members, wallet, ledger, purchases, agents, campaigns, calls), suspend, reset MFA, internal notes | Staff can answer any support question from one screen |
| 7.3 | Purchase requests queue + purchases list | Requests → recorded → minutes credited |
| 7.4 | Provider & system page: HumanAwaaz pool (manual balance entries), liability vs pool alert, queue depth, poller health | Alert fires when pool < liability × 1.2 |
| 7.5 | Reports: revenue/usage/margin by day/plan/org, CSV export, daily summary email to you | You receive the daily email |
| 7.6 | Hardening: backups (Supabase Pro + nightly encrypted `pg_dump` off-site), restore drill, rate limits, CSP/CORS, OWASP ZAP scan, retention purge job | Restore drill succeeds; scan clean |
| 7.7 | Legal pages: Terms, Privacy, Acceptable Use, Refund policy (prepaid, non-expiring minutes) | Published and linked at sign-up |
| 7.8 | Pilot: 2–3 real customers for 2 weeks, on Supabase Pro | No manual DB fixes needed; billing matches HumanAwaaz usage |

**🚀 MVP launch after Stage 7.**

### Stage 8 — Public website & SEO · Priority: P1 · ✅ built 22 Nov 2026 (see [STAGE_8_STATUS.md](STAGE_8_STATUS.md); Search Console + Lighthouse after deploy)
| # | Step | Done when |
|---|---|---|
| 8.1 | Marketing pages: home, features, pricing (₹5/min + GST, plan cards), use-cases, contact | Lighthouse ≥ 90 on all four scores |
| 8.2 | Technical SEO: sitemap, robots (block `/app`, `/admin`), canonical, OG tags, JSON-LD, Search Console | Indexed in Google |
| 8.3 | Blog + Hindi/Hinglish landing pages | First 5 articles live |

### Stage 9 — Public API & docs · Priority: P1 · ✅ built 22 Nov 2026 (see [STAGE_9_STATUS.md](STAGE_9_STATUS.md))
| # | Step | Done when |
|---|---|---|
| 9.1 | API keys (hashed, scoped, shown once) in `/app/developers`, gated by plan feature | Key works; revoked key fails |
| 9.2 | `/v1` endpoints: agents, calls, campaigns, balance; our own IDs and error codes; idempotency; rate-limit headers | Contract tests pass; no provider data in responses |
| 9.3 | Outbound webhooks (HMAC-signed): `call.completed`, `campaign.completed`, `balance.low`, with retries and delivery log | Customer receives signed events |
| 9.4 | Docs site at `/docs` from OpenAPI, Calling Agex branding only, code samples | Published |

### Stage 10 — Payment gateway · Priority: P2 · ✅ built 22 Nov 2026, off until Razorpay keys are added (see [STAGE_10_STATUS.md](STAGE_10_STATUS.md))
| # | Step | Done when |
|---|---|---|
| 10.1 | Pick gateway (Razorpay/Cashfree), complete business KYC | Live keys available |
| 10.2 | Order → checkout → signed webhook → credit minutes (idempotent), amounts from DB plan only | Test and live payments credit correctly once |
| 10.3 | Automatic GST invoices, refunds (admin-only), settlement reconciliation | Invoices match payments |

### Stage 11 — White-label resellers · Priority: P2 · ✅ built 24 Nov 2026 (see [STAGE_11_STATUS.md](STAGE_11_STATUS.md); custom domains need the one-time Cloudflare setup)
| # | Step | Done when |
|---|---|---|
| 11.1 | Reseller org type: branding (logo, colours, name, support email) | Reseller's clients see only reseller brand |
| 11.2 | Reseller creates client orgs and transfers minutes from wholesale wallet | Transfers balanced in ledger |
| 11.3 | Custom domains via Cloudflare for SaaS | `app.reseller.com` works with SSL |
| 11.4 | Reseller-branded API docs | Published per reseller |

### Stage 12 — Later
Inbound calls, CRM integrations (Google Sheets, Zoho, HubSpot), second AI provider for redundancy, self-serve agent creation (if HumanAwaaz adds agent APIs), IVR module.

---

## What happens next
✅ Stage 1–3 detailed design: **[DESIGN_STAGES_1-3.md](DESIGN_STAGES_1-3.md)**.
✅ Stage 4–5 detailed design: **[DESIGN_STAGES_4-5.md](DESIGN_STAGES_4-5.md)**.
✅ Stage 6–7 detailed design: **[DESIGN_STAGES_6-7.md](DESIGN_STAGES_6-7.md)**. The MVP is now fully designed.
Next: start Stage 1 implementation once the domain and VPS details are confirmed.
