# Calling Agex — Detailed Design: Stages 6–7

**Date:** 22 Nov 2026 · **Status:** Draft for approval (no code yet)
**Covers:** Stage 6 Customer dashboard · Stage 7 Admin panel, reports & launch readiness
**Builds on:** [DESIGN_STAGES_1-3.md](DESIGN_STAGES_1-3.md), [DESIGN_STAGES_4-5.md](DESIGN_STAGES_4-5.md)

Wireframes below are **layout sketches only**, not final visual design. Visual design (colours, logo, typography) is a separate step once the brand is ready.

---

# STAGE 6 — CUSTOMER DASHBOARD (`/app`)

## 6.1 UI foundation

| Item | Decision |
|---|---|
| Components | shadcn/ui (Radix-based, accessible) + Tailwind CSS |
| Tables | TanStack Table: server-side pagination (cursor), sorting, column visibility, CSV export button |
| Charts | Recharts (line, bar, donut, heatmap via custom grid) |
| Data fetching | TanStack Query: caching, background refresh, retry; polling only where noted |
| Forms | react-hook-form + shared zod schemas (same validation as the API) |
| URL state | Filters, tabs and pagination live in the URL query, so views are shareable and the back button works |
| Theming | **CSS variables** for brand colours, logo and name. Default is Calling Agex; later these are loaded from `org_branding` for white-label (Stage 11) with no component changes. Light + dark mode. |
| Responsive | Desktop-first, fully usable at 360 px (sidebar becomes a drawer, tables become card lists) |
| Accessibility | WCAG 2.1 AA: keyboard navigation, focus rings, contrast, aria labels |
| Language | English at launch; all strings in a message catalog (i18n-ready for Hindi later) |
| Number formats | Indian grouping (`1,00,000`), `₹` with 2 decimals, durations `m:ss`, dates in the org timezone (IST default) |
| Performance budget | First load < 2.5 s on 4G, route change < 500 ms, API p95 < 300 ms for list endpoints |

## 6.2 App shell

```
┌──────────────────────────────────────────────────────────────────────────┐
│ [Logo] Calling Agex     [Org: ABC Motors ▾]   ⏱ 1,240 min  [+ Buy]  🔔  (A)│  ← top bar
├───────────────┬──────────────────────────────────────────────────────────┤
│ ▸ Dashboard   │  ⚠ banner area (low balance / deficit / agent needs input │
│ ▸ Agents      │     / calling paused / maintenance)                       │
│ ▸ Campaigns   │                                                          │
│ ▸ Calls       │                 PAGE CONTENT                             │
│ ▸ Contacts    │                                                          │
│ ▸ Analytics   │                                                          │
│ ▸ Billing     │                                                          │
│ ─────────     │                                                          │
│ ▸ Team        │                                                          │
│ ▸ Settings    │                                                          │
│ ▸ Developers  │  (Stage 9 — hidden until plan has api_access)            │
│               │                                                          │
│ [Help & support]                                                         │
└───────────────┴──────────────────────────────────────────────────────────┘
```

- **Balance pill**: available minutes, refreshed every 30 s. It turns amber when ≤ `low_balance_minutes` and red at ≤ 0 or deficit. Click opens Billing.
- **Org switcher**: only shown if the user belongs to more than one org.
- **Notifications bell**: in-app notifications (see 6.11).
- **Sidebar items are hidden by role**. For example, a viewer doesn't see Billing actions or Team management. The API enforces the same rules regardless.

**Banner priority** (only the top two are shown):
1. Platform calling paused
2. Org suspended
3. Minute deficit
4. Balance zero
5. Agent needs your input
6. Low balance
7. Maintenance notice

## 6.3 Onboarding checklist (until all steps are done)
Shown on the Dashboard as a progress card:
1. ✅ Verify email
2. Complete business profile (name, state, GSTIN optional)
3. Create your first agent
4. Agent goes live (by our team)
5. Buy minutes
6. Import contacts
7. Launch your first campaign

Each step links to its page. Completion is computed by the server (`GET /onboarding`), so it can't be faked.

## 6.4 Dashboard (`/app`)

```
┌─ Onboarding checklist (if incomplete) ───────────────────────────────────┐
├──────────────┬──────────────┬──────────────┬──────────────┬──────────────┤
│ Minutes left │ Calls today  │ Answer rate  │ Minutes used │ Live         │
│ 1,240        │ 312          │ 46%          │ 188 (today)  │ campaigns: 2 │
│ ≈ ₹6,200     │ ▲12% vs yday │ 7-day: 44%   │ 30d: 4,210   │              │
├──────────────┴──────────────┴──────┬───────┴──────────────┴──────────────┤
│ Calls & answered — last 14 days    │ Outcomes (7 days) donut              │
│ (bar: attempted, line: answered)   │ answered / no answer / busy / failed │
├────────────────────────────────────┴──────────────────────────────────────┤
│ Active campaigns: name · agent · progress bar · answered · minutes · ⏸    │
├───────────────────────────────────────────────────────────────────────────┤
│ Recent calls (10): time · number (masked) · agent · status · duration     │
└───────────────────────────────────────────────────────────────────────────┘
```
- API: `GET /orgs/:id/dashboard?tz` returns cards, the 14-day series, outcomes, active campaigns and recent calls in **one request**.
- Refresh: every 30 s while the tab is visible.
- Empty state: illustrations + "Create your first agent" CTA.

## 6.5 Agents
Specified in [DESIGN_STAGES_4-5 §5.10](DESIGN_STAGES_4-5.md). UI additions:
- Agent card shows a **status pill**, language, voice, caller number, "last used", and calls in the last 7 days.
- **Agent Builder layout:** left stepper (Basics → Business → Opening → Conversation → Closing → Review); right panel "Call flow preview" outlining the greeting, disclosure, goals, questions and closing. Autosaves the draft every 10 s.
- **Status timeline** on agent detail: Draft → Submitted → Setting up → Live, with timestamps and setup-team notes.

## 6.6 Campaigns

**List (`/app/campaigns`):** tabs for All · Running · Scheduled · Paused · Completed · Drafts. Columns: name, agent, status (+ blocked reason chip), progress, answered, minutes used, created by, started.

**New campaign wizard (`/app/campaigns/new`):**
1. **Agent**: only `live` agents are selectable; others show why they're disabled.
2. **Audience**: choose lists and/or upload. Shows counts: total → after removing invalid / suppressed / frequency-capped / duplicates, which gives the final count.
3. **Schedule**: start now or at a date/time; calling window; days of week. Shows "Calls will only be placed between 10:00–19:00 IST".
4. **Compliance**: purpose (service / transactional; promotional only if enabled for the org); consent declaration checkbox (versioned text); disclosure reminder.
5. **Review & estimate**: recipients, worst-case and typical minutes, ₹ value at ₹5/min, current balance. Shows a warning if the balance is below the typical estimate (it's allowed if one chunk is covered, and the campaign auto-pauses at zero).
6. **Launch** (sends an `Idempotency-Key`, so a double-click is safe).

**Campaign detail (`/app/campaigns/[id]`):**
```
┌ Header: name · status pill · [Pause] [Stop] · agent · purpose · window ┐
├ Banner if blocked: "Waiting — outside calling window, resumes 10:00"   ┤
├ Progress: ███████░░░ 68%  (dispatched 680 / 1,000)                     ┤
├ Cards: answered 301 · no answer 290 · busy 52 · failed 9 · minutes 612 ┤
├ Chart: answered per hour (today)                                       ┤
├ Recipients table: number · name · status · attempts · duration · call ↗┤
└ Export CSV                                                             ┘
```
- Polls `GET /campaigns/:id/progress` every 10 s while running. Stops polling when completed, stopped or paused.
- **Stop** requires a confirmation dialog ("Calls already in progress will finish. Remaining numbers will be cancelled.").

## 6.7 Calls

**History (`/app/calls`):**
- Filters: date range (presets: today, 7d, 30d, custom), campaign, agent, status, duration ≥ X, number search.
- Columns: time, number, contact name, agent, campaign, status, duration, minutes billed.
- Server-side cursor pagination, 50 per page. CSV export runs as an async job: "We'll email you the link" for > 5,000 rows.

**Call detail (`/app/calls/[id]`):**
```
┌ Number · contact · status pill · 3:12 talk · 4 min billed · 21 Nov 14:05 ┐
├ Links: campaign ↗ · agent ↗ · contact ↗        [Mark as opted out]       ┤
├ Summary card                                                             ┤
├ Transcript: speaker-labelled bubbles (Agent / Customer), search box,     ┤
│ copy, download .txt                                                      │
├ Timeline: queued → dispatched → answered → transcript ready → billed     ┤
└──────────────────────────────────────────────────────────────────────────┘
```
- Transcript parsing: the provider returns a speaker-labelled string ✅ (format unspecified ❓). The parser splits on detected speaker labels and **falls back to plain text** if the format is unknown.
- Transcript visibility: org setting `transcript_min_role` (default `member`). Below that role, the summary is shown but the transcript is hidden.
- Pending transcript: shows "Transcript is being prepared…" (sweep job, §5.6 of the Stage 4–5 design). Purged: "Removed after N days per your retention setting".

## 6.8 Contacts
As in the Stage 4–5 design §5.1. UI details:
- **Import wizard** with 3 steps:
  1. Upload (drag-and-drop, sample CSV download)
  2. Map columns (auto-detects "phone", "mobile", "name")
  3. Result, with counts and a downloadable error report
- **Contact drawer:** details, attributes, consent fields, call history for this number, opt-out toggle.
- **Bulk actions:** add to list, remove from list, opt out, delete (soft).

## 6.9 Analytics (`/app/analytics`)

Filters: date range, agent, campaign. Compare to the previous period.

| Widget | Definition |
|---|---|
| Calls attempted | count of calls (all statuses) |
| Answered | count `status='answered'` |
| **Answer rate** | answered ÷ attempted |
| Avg talk time | Σ duration_seconds ÷ answered |
| Minutes used | Σ billed_minutes |
| Cost (₹) | Σ ledger usage revenue_paise ÷ 100 (exact, from lot rates) |
| Outcome mix | donut by status |
| Calls by day | stacked bars by status |
| **Best hours** | heatmap day-of-week × hour, colour = answer rate |
| Campaign comparison | table: campaign, attempted, answer rate, avg talk, minutes, cost |
| Agent comparison | same, per agent |

**Backing data:** rollup table `call_stats_hourly`. It is updated by the worker during settlement and status changes (upsert, idempotent via recompute of the affected hour), so analytics queries never scan the raw `calls` table.

| Column | Type |
|---|---|
| org_id, agent_id, campaign_id (nullable) | uuid |
| hour_ist | timestamptz (truncated to hour, IST) |
| attempted, answered, no_answer, busy, failed | int |
| talk_seconds, billed_minutes | bigint |
| revenue_paise | bigint |

PK `(org_id, hour_ist, agent_id, coalesce(campaign_id))`. Daily and monthly views aggregate this table. A nightly job recomputes yesterday from raw calls to self-heal any drift.

## 6.10 Team, Settings, Billing
- **Team**: as in Stage 2 §2.9. Members table, invite dialog, pending invites, role change with a confirmation for downgrades.
- **Settings tabs**:
  - Organization (name, address, state, GSTIN)
  - Calling (window, days, est. minutes per call, low-balance threshold)
  - Privacy (transcript retention, transcript min role, require MFA for members)
  - Notifications (which emails to receive)
  - Security (own password, MFA enrolment, active sessions sign-out)
  - Profile
- **Billing**: as in Stage 3 §3.9.

## 6.11 Notifications

**`notifications` table:** `id, org_id, user_id (null = all eligible members), type, title, body, link, severity (info|warning|critical), read_at, created_at`.

| Type | In-app | Email (default) | Who |
|---|---|---|---|
| Agent live / needs input / rejected | ✅ | ✅ | managers+ |
| Campaign completed / auto-paused (minutes, agent) | ✅ | ✅ | campaign creator + admins |
| Low balance / zero balance / deficit | ✅ | ✅ (max 1 per 24 h per type) | owners/admins |
| Minutes credited / purchase voided | ✅ | ✅ | owners/admins |
| Import finished / export ready | ✅ | ✅ | the requester |
| New member joined | ✅ | — | admins |

Email preferences are per user, per type (`notification_prefs`). Critical billing emails can't be fully disabled; owners always receive them.

## 6.12 Help & support (MVP)
- Help drawer: short FAQ, "How agents are set up", "How minutes are charged", support email/WhatsApp link (from platform settings).
- "Contact support" form: creates a `support_requests` row (`org_id, user_id, subject, message, page_url, status`), emails support, and appears in `/admin`.

## 6.13 Stage 6 API additions
| Method & path | Purpose |
|---|---|
| GET `/orgs/:id/dashboard` | all dashboard widgets in one call |
| GET `/orgs/:id/onboarding` | checklist state |
| GET `/orgs/:id/analytics/summary?from&to&agent&campaign` | KPI cards + previous-period comparison |
| GET `/orgs/:id/analytics/series?metric&granularity=hour\|day` | chart series |
| GET `/orgs/:id/analytics/heatmap` | dow × hour |
| GET `/orgs/:id/analytics/breakdown?by=campaign\|agent` | tables |
| GET `/notifications` · POST `/notifications/read` | bell |
| GET · PATCH `/me/notification-prefs` | preferences |
| POST `/support-requests` | help form |

## Stage 6 acceptance
- [ ] Every page has loading, empty, error and permission-denied states.
- [ ] Each role sees exactly the allowed navigation and actions (Playwright test per role).
- [ ] Dashboard and analytics numbers equal raw-table queries for a seeded dataset (automated comparison test).
- [ ] Campaign progress updates within 10 s; polling stops when not running or when the tab is hidden.
- [ ] Usable at 360 px width; Lighthouse accessibility ≥ 90.
- [ ] No provider name or ID appears in any page, export or email (denylist scan in E2E).

---

# STAGE 7 — ADMIN PANEL & LAUNCH READINESS

## 7.1 Admin panel design language
Inspired by well-regarded SaaS back-offices (Stripe Dashboard, Vercel, Linear, and the open-source shadcn/ui "dashboard" and Tremor examples). Common patterns adopted:
- **Dense, calm layout:** left sidebar with grouped sections, compact top bar, and content organised as **KPI cards → charts → data tables**.
- **Global command palette** (⌘K / Ctrl+K): jump to any org, user, purchase, call or campaign by email, phone, org name, receipt number or ID.
- **Everything is a filterable table** with saved views, column chooser and CSV export.
- **Detail pages use tabs**, and a right-hand "activity" column shows the audit trail for that record.
- **Destructive actions** (suspend, void, adjust, global pause) open a dialog that **requires a reason** and shows exactly what will change.
- A distinct accent colour + "ADMIN" badge so staff never confuse it with the customer app. Staff environment label (STAGING / PROD) is always visible.

```
┌──────────────────────────────────────────────────────────────────────────┐
│ ADMIN · PROD   [⌘K Search orgs, users, receipts, calls…]   🔔 3   (S) ▾ │
├────────────────┬─────────────────────────────────────────────────────────┤
│ OVERVIEW       │                                                         │
│  ▸ Dashboard   │                                                         │
│ CUSTOMERS      │                                                         │
│  ▸ Organizations│                                                        │
│  ▸ Users       │                    PAGE                                 │
│  ▸ Support     │                                                         │
│ OPERATIONS     │                                                         │
│  ▸ Agent setup ③│                                                        │
│  ▸ Campaigns   │                                                         │
│  ▸ Calls       │                                                         │
│  ▸ Billing review ②│                                                     │
│ MONEY          │                                                         │
│  ▸ Purchase requests ①│                                                  │
│  ▸ Purchases   │                                                         │
│  ▸ Plans       │                                                         │
│  ▸ Reports     │                                                         │
│ PLATFORM       │                                                         │
│  ▸ Provider & pool│                                                      │
│  ▸ System      │                                                         │
│  ▸ Suppression │                                                         │
│ ADMIN          │                                                         │
│  ▸ Staff       │                                                         │
│  ▸ Audit log   │                                                         │
│  ▸ Settings    │                                                         │
└────────────────┴─────────────────────────────────────────────────────────┘
```
Badge counts on the sidebar show work waiting: open setup tasks, billing reviews, purchase requests, support requests.

## 7.2 Admin Dashboard (`/admin`)

```
┌ Alerts strip: 🔴 Pool coverage 0.9× · 🟠 2 setup tasks overdue · 🟠 1 failed send ┐
├──────────┬──────────┬──────────┬──────────┬──────────┬──────────┬────────────┤
│ Revenue  │ GST      │ Minutes  │ Minutes  │ Gross    │ Paying   │ Pool       │
│ sold MTD │ collected│ sold MTD │ used MTD │ margin   │ customers│ coverage   │
│ ₹2.4L    │ ₹43.2K   │ 48,000   │ 31,250   │ ₹78.1K   │ 37       │ 1.6×       │
├──────────┴──────────┴──────────┴────┬─────┴──────────┴──────────┴────────────┤
│ Revenue sold vs consumed (30 days)  │ Minutes used per day + answer rate     │
├─────────────────────────────────────┼────────────────────────────────────────┤
│ Sign-up funnel (30 days)            │ Top 10 customers by minutes (30 days)  │
│ signed up → verified → org → agent  │                                        │
│ submitted → live → paid → 1st camp. │                                        │
├─────────────────────────────────────┴────────────────────────────────────────┤
│ Live now: running campaigns · active lanes · calls in last 15 min           │
├──────────────────────────────────────────────────────────────────────────────┤
│ Work queues: setup tasks (SLA) · purchase requests · billing review · support│
└──────────────────────────────────────────────────────────────────────────────┘
```
Period selector: Today · 7d · MTD · Last month · Custom. All money figures exclude GST unless labelled.

## 7.3 KPI definitions (single source of truth)

All periods use IST day boundaries. "Confirmed purchase" means `purchases.status='confirmed'`, dated by `confirmed_at`.

| KPI | Definition |
|---|---|
| **Revenue sold** | Σ `purchases.subtotal_paise` (confirmed in period) |
| **GST collected** | Σ `gst_paise`, split CGST / SGST / IGST |
| **Gross receipts** | Σ `total_paise` |
| **Minutes sold** | Σ `purchases.minutes` (confirmed in period) |
| **Minutes granted** | Σ `grant_credit` / positive adjustment minutes (free) |
| **Minutes used** | Σ `calls.billed_minutes` where `billing_state='settled'` (by call date) |
| **Revenue consumed** | Σ `ledger_entries.revenue_paise` for `usage` + `deficit_recovery` |
| **Provider cost** | Σ `ledger.cost_paise` (customer usage) **+** staff/internal/orphan-internal minutes × 250 |
| **Gross margin** | revenue consumed − provider cost; **margin %** = margin ÷ revenue consumed |
| **Unused minutes (liability)** | Σ `minute_lots.minutes_remaining` (all orgs) − Σ `wallets.deficit_minutes` |
| **Liability ₹** | Σ `minutes_remaining × rate_paise` |
| **Pool estimate** | last `provider_pool_entries.balance_minutes` − billed + internal minutes since that entry |
| **Pool coverage** | pool estimate ÷ unused minutes (alert < 1.2×, critical < 1.0×) |
| **Sign-ups** | new `auth.users` in period; **verified** = email confirmed |
| **Funnel steps** | org created → agent submitted → agent live → first confirmed purchase → first campaign launched (each counted once per org, by first occurrence) |
| **Paying customers** | orgs with ≥ 1 confirmed purchase ever (and "active paying" = also ≥ 1 call in last 30 days) |
| **ARPA (30d)** | revenue consumed ÷ active paying orgs |
| **Answer rate (platform)** | answered ÷ attempted |
| **Setup time** | median (agent version `applied_at` − `submitted_at`) for new agents; SLA breaches = tasks past `due_at` |
| **At-risk customers** | balance > 0 and no calls in 14 days, **or** paid before and balance < 10% of last purchase with no request in 7 days (upsell list) |

**Implementation:**
- `platform_stats_daily` (one row per IST day) is computed by a nightly job from source tables.
- **Today** is computed live with direct queries; indexes keep them cheap at MVP scale.
- Org-level stats come from `call_stats_hourly`.
- A nightly **consistency job** compares `platform_stats_daily` with the ledger totals and alerts on mismatch.

## 7.4 Customers

**Organizations list:**
- Columns: name, type, status, plan (last purchased), available minutes, deficit, lifetime paid, minutes used 30d, agents (live/total), last activity, created.
- Filters: status, type, has deficit, no agent yet, setup pending, at-risk, created range.
- Saved views: "New this week", "Waiting for agent", "Low balance", "At risk".

**Organization detail, tabs:**
| Tab | Content |
|---|---|
| Overview | profile, GST details, KPIs (30d), onboarding progress, staff notes & tags, quick actions |
| Members | users, roles, last sign-in, MFA status |
| Agents | agents, versions, setup tasks, provider link (staff can see HumanAwaaz agent ID) |
| Campaigns | list + controls |
| Calls | filtered call table, transcripts (access audited) |
| Billing | wallet, lots, ledger, purchases, requests, **Adjust minutes**, receipts |
| Compliance | purpose settings, promotional enabled?, DLT details, consent declarations, opt-outs, complaints |
| Support | support requests from this org |
| Activity | audit log for the org |

- **Quick actions:** suspend/unsuspend, adjust minutes, record purchase, enable promotional (with DLT verification fields), reset a user's MFA, resend verification, add note.
- **"View as customer" (read-only):** renders the customer pages for that org using admin endpoints. **There is no login-as**, so staff can never act as the customer. Every view is audited.

**Users:** search by email/phone; detail shows memberships, sign-in history (from Supabase), MFA status, staff flag.

**Support:** inbox of `support_requests` (open / waiting / closed), with assignee and internal notes. Replies happen by email at MVP; a reply log field records what was said.

## 7.5 Operations
- **Agent setup**: the queue and task screen from the Stage 4–5 design §4.4, plus a **Kanban toggle** (Open → In progress → Waiting customer → Done) and SLA colouring.
- **Campaigns** (platform-wide): live view of running campaigns with lane state, blocked reasons, chunk progress; pause/stop any (reason required).
- **Calls**: global search; transcript view audited.
- **Billing review**: orphan / review calls with context (agent, org, number, duration). Actions: charge N minutes · mark internal · no charge. Bulk-resolve supported.

## 7.6 Money
- **Purchase requests**: open queue, oldest first, showing the amount (₹5,900 style breakdown) and the customer's note. Actions: record payment → confirm, or cancel.
- **Purchases**: tabs for Pending / Confirmed / Void. Record dialog (method, reference, paid date, proof upload, custom minutes/rate with warning). Confirm (finance / super_admin; two-person rule optional). Void. Receipt download.
- **Plans**: editor with a live price preview (`1,000 × ₹5 = ₹5,000 + ₹900 GST = ₹5,900`), features JSON as a form, visibility, ordering, activate/deactivate.

### Reports (`/admin/reports`)
Each report has filters and CSV export.

| Report | Contents |
|---|---|
| Revenue & GST | by day/month: subtotal, CGST, SGST, IGST, total, count |
| **GST register (for your CA)** | one row per confirmed purchase: receipt no., date, buyer name, GSTIN, state code, taxable value, CGST, SGST, IGST, total, payment method & reference |
| Usage | minutes used by day / org / agent / campaign |
| Margin | revenue consumed, provider cost, margin by day / org / plan |
| Liability | unused minutes per org with ₹ value; pool coverage history |
| Customers | sign-ups, funnel conversion by week, paying vs non-paying |
| Agent setup | tasks completed, median setup time, SLA breaches, rejections by reason |
| Provider reconciliation | our billed minutes vs pool entries (daily), discrepancy % |
| Compliance | opt-outs added, complaints, suppressed-at-dispatch counts |

**Daily summary email** to you (and super_admins) at 09:00 IST covering yesterday:
- revenue sold & GST
- minutes sold / used
- margin
- new sign-ups / new paying customers
- campaigns run, answer rate
- pool estimate & coverage
- overdue setup tasks
- open requests
- any critical alerts

## 7.7 Platform
- **Provider & pool**: balance-entry form (from HumanAwaaz Studio), estimated pool chart, burn rate (7-day average minutes/day), "days of pool left", liability and coverage. List of all provider agents with link status (incl. unassigned).
- **System**: worker heartbeat, lane table (agent, org, state, active chunk, last poll), circuit breaker state, provider error rate (15 min), queue depth per job type, last run of each cron job, platform flags with the **global dispatch pause/resume switch** (reason required), app version / last deploy.
- **Suppression**: platform-wide list (add/remove/bulk CSV, reason).

## 7.8 Admin settings
| Section | Settings |
|---|---|
| Company & payments | legal name, GSTIN, state, address, bank/UPI details, receipt prefix, default rate (₹5), GST rate |
| Calling | chunk size, platform hard calling window, frequency cap, allowed country codes, promotional allowed globally, setup SLA hours, test-call limits |
| Notifications | staff alert recipients, daily summary recipients, Telegram/email alert targets |
| Security | two-person rule for purchase confirmation, admin idle timeout, staff IP allow-list (optional) |
| Branding | default product name, logo, colours, support email/WhatsApp (white-label hooks for later) |
| Templates | email templates, agent templates |

## 7.9 Stage 7 admin API additions
| Method & path | Purpose |
|---|---|
| GET `/admin/dashboard?period` | all overview widgets |
| GET `/admin/search?q` | command palette (orgs, users, purchases by receipt, calls by number/ID, campaigns) |
| GET `/admin/orgs/:id/view-as/*` | read-only customer views (audited) |
| POST `/admin/orgs/:id/notes` · tags | staff notes |
| GET `/admin/reports/:report?filters` · `…/export` | reports + async CSV |
| GET · PATCH `/admin/support-requests` | support inbox |
| GET `/admin/stats/daily?from&to` | platform_stats_daily |

---

## 7.10 Launch readiness

### A. Infrastructure & data safety
| Item | Decision |
|---|---|
| Supabase | **Upgrade prod to Pro** (daily backups, no pausing, 8 GB DB). Turn on: email confirmation, leaked-password protection, MFA (TOTP), captcha (Turnstile), JWT expiry 15 min, custom SMTP. Disable unused auth providers. Storage buckets private. Data API exposes no `app` schema. |
| Off-site backups | Nightly `pg_dump` (custom format) from the VPS → encrypted with `age` → **Backblaze B2** (10 GB free) or Google Drive. Retention: 14 daily + 12 monthly. Storage buckets (receipts, proofs) synced weekly. |
| Restore drill | Before launch, then quarterly: restore the latest dump into a scratch Supabase project, run invariant checks, record time-to-restore (target < 2 h). |
| VPS recovery | `infra/scripts/bootstrap-vps.md` + Compose files mean a new VPS can be serving in < 1 h (DB is off-box). Hostinger snapshot weekly if available. |
| Capacity check | Transcript storage: ~5–10 KB/call, so 100k calls ≈ 0.5–1 GB. That fits Pro. The retention purge keeps it bounded. |

### B. Monitoring & alerting
Alert channels: **email + Telegram bot** (free, instant on phone). WhatsApp alerts can be added later.

| Signal | Threshold | Severity |
|---|---|---|
| API or web down (Uptime Kuma via Cloudflare) | 2 failed checks (1 min) | 🔴 |
| Worker heartbeat stale | > 2 min | 🔴 |
| Provider 401 / 402 | any | 🔴 (auto platform pause) |
| Pool coverage | < 1.2× warn, < 1.0× critical | 🟠 / 🔴 |
| Circuit breaker open | > 5 min | 🟠 |
| Wallet invariant violation | any | 🔴 |
| Stats consistency mismatch | any | 🟠 |
| Chunk stuck (`sending`/`active` > 30 min without poll progress) | any | 🟠 |
| Job failures (pg-boss) | > 5 in 15 min for a job type | 🟠 |
| Setup task overdue | past SLA | 🟡 (daily digest) |
| Purchase request unhandled | > 4 business hours | 🟡 |
| DB size | > 70% of plan | 🟡 |
| TLS cert / domain expiry | < 21 days | 🟡 |

Optional: Sentry free tier for frontend and API exceptions, with PII scrubbing.

### C. Security hardening checklist
- [ ] Security headers: CSP (self + Supabase + Turnstile + Cloudflare), HSTS, X-Frame-Options DENY, Referrer-Policy strict-origin, Permissions-Policy.
- [ ] CORS limited to the app origin(s).
- [ ] Rate limits verified (auth, test calls, imports, exports, admin search).
- [ ] `pnpm audit` / Dependabot clean of high/critical findings.
- [ ] OWASP ZAP baseline scan on staging: no high findings.
- [ ] RLS isolation suite + role-matrix suite green.
- [ ] Denylist scan: no "HumanAwaaz"/provider IDs in customer-facing responses, pages, emails or exports.
- [ ] Secrets: rotate everything used during development before launch (Supabase service key, DB password, HumanAwaaz key regenerated, Turnstile secret).
- [ ] Staff accounts: MFA enrolled, Cloudflare Access policy limited to staff emails, unused accounts removed.
- [ ] Logs reviewed for PII leakage (sample 1 day of staging logs).
- [ ] Storage: all buckets private; signed URLs ≤ 5 min.

### D. Load & resilience test (staging, fake provider)
- k6: 100 concurrent dashboard users (p95 < 300 ms on list endpoints), 20 active lanes × 25-number chunks, import of 100k rows in parallel.
- Chaos: kill the worker mid-chunk, restart, and confirm no double send and no lost settlement. Block provider traffic for 10 min to confirm the breaker, pause banner and clean recovery.
- Expected footprint check: web + api + worker < 1.5 GB RAM on the VPS.

### E. Runbooks (`docs/runbooks/`, one page each)
| Runbook | Key steps |
|---|---|
| **Provider pool empty / low** | Confirm in Studio → recharge with HumanAwaaz → enter new balance in admin → resume platform dispatch → check blocked campaigns resumed |
| **Provider outage / errors** | Check breaker and error rate → confirm with provider → status banner → leave campaigns blocked (they auto-resume) → after recovery, run backfill job and check review queue |
| **API key rotation / suspected leak** | Regenerate in Studio (old key dies immediately) → update worker env → restart worker → verify `/ready` + agent sync → audit `provider_api_log` for unknown activity |
| **VPS down** | Check Hostinger status → restart / restore snapshot or bootstrap new VPS → deploy last tag → point DNS (Cloudflare) → verify |
| **Supabase outage** | Status page → maintenance banner → no action on data → after recovery, verify invariants and backfill calls |
| **Bad deploy** | Re-deploy previous tag (`deploy-prod` with tag input) → if a migration is involved, follow expand/contract (no destructive rollbacks) |
| **Wrong charge / customer dispute** | Find call(s) → compare billed minutes to duration and provider record → adjustment with reason → note on org → reply to customer |
| **Complaint / abusive use** | Pause org campaigns → add numbers to platform suppression → review agent script and consent evidence → suspend org if needed (reason) → keep records |
| **Data breach (suspected)** | Contain (rotate secrets, revoke sessions, block access) → assess scope from audit/logs → notify affected customers ⚖️ and, per DPDP Rules, the Data Protection Board and affected individuals within prescribed timelines → post-mortem |
| **Data deletion request** | Verify requester (customer org owner, or data principal via the customer) → delete/anonymise contact + transcripts → confirm in audit log |

### F. Legal & customer-facing pages (⚖️ drafted with counsel)
- Terms of Service (prepaid, non-expiring minutes; acceptable use; customer is responsible for consent, DLT where applicable, and calling-purpose accuracy; suspension rights)
- Privacy Policy (DPDP notice for our own users)
- **Data Processing Addendum** (customer = data fiduciary for their contacts; Calling Agex = processor; sub-processors listed generically, e.g. "AI voice infrastructure partner", ⚖️ confirm whether naming is required)
- Acceptable Use Policy (prohibited content/purposes, impersonation, harassment, calling hours)
- Refund & Cancellation Policy (prepaid minutes, refund conditions for unused minutes)
- Grievance Officer contact (DPDP / IT Rules)

All are linked at sign-up (checkbox with versioned acceptance stored: `terms_acceptances(user_id, doc, version, accepted_at, ip)`) and in the footer.

### G. Pilot (2 weeks)
- 2–3 friendly customers, real agents, real campaigns of ≤ 500 numbers each.
- Daily staff check: invariants, review queue, pool coverage, provider vs our minutes, support requests.
- **Exit criteria:**
  - zero wallet invariant violations
  - billed minutes = HumanAwaaz minute decrease (± 1%)
  - no duplicate dials
  - no manual DB edits needed
  - setup SLA met for every agent
  - each customer completes a campaign end-to-end without staff help except agent setup

### H. Go-live checklist
- [ ] Domain + Cloudflare final settings; HSTS on
- [ ] Prod Supabase on Pro; backups + off-site dump verified; restore drill done
- [ ] All secrets rotated; staff MFA + Cloudflare Access
- [ ] Monitoring and alerts firing to email + Telegram (tested)
- [ ] Legal pages published; acceptance stored at sign-up
- [ ] HumanAwaaz written white-label/reseller permission on file; pool topped up ≥ 2× expected first-month usage
- [ ] Platform settings filled (GSTIN, bank/UPI, receipt prefix); first plans created
- [ ] Runbooks reviewed; you've practised "pool empty" and "key rotation" once on staging
- [ ] Pilot exit criteria met

## Stage 7 acceptance
- [ ] Every KPI on the admin dashboard matches a reference SQL query over the seeded dataset (automated test per KPI).
- [ ] The GST register export reconciles to confirmed purchases (count and totals).
- [ ] Command palette finds an org by name, a user by email, a purchase by receipt number and a call by number.
- [ ] Every admin mutating action requires a reason where specified and appears in the audit log with before/after.
- [ ] "View as customer" is read-only (all mutation endpoints reject) and is audited.
- [ ] Daily summary email arrives with correct figures.
- [ ] Alert test: simulated 402, stale worker, invariant violation and pool < 1.0× each reach Telegram + email within 2 min.
- [ ] Restore drill and chaos tests pass; go-live checklist complete.

---

## Design status after this document
| Stage | Design |
|---|---|
| 0 Preparation | Roadmap ([ROADMAP_STEPS.md](ROADMAP_STEPS.md)) |
| 1–3 | ✅ [DESIGN_STAGES_1-3.md](DESIGN_STAGES_1-3.md) |
| 4–5 | ✅ [DESIGN_STAGES_4-5.md](DESIGN_STAGES_4-5.md) |
| 6–7 | ✅ this document → **MVP fully designed** |
| 8–12 | Outline only (roadmap); detailed design after launch priorities are confirmed |

**Before implementation can start, still needed from you:** the domain decision, VPS details, ARMEDIAS GST/bank details, and the HumanAwaaz answers (at least white-label permission and the caller-ID/DLT question). Stage 1 can begin as soon as the domain and VPS details are in.
