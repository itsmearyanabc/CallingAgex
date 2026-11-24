# Calling Agex — Technical Discovery & Architecture Plan

> **Update 22 Nov 2026:** scope narrowed to **AI calling only**: prepaid plans at ₹5/min, Razorpay, white-label resellers, Cloudflare, `/admin`. See **[SYSTEM_ARCHITECTURE_V2.md](SYSTEM_ARCHITECTURE_V2.md)**, which supersedes this file's IVR, billing, frontend and roadmap sections. §1 (HumanAwaaz audit) and §9 (compliance) remain valid.

**Owner:** ARMEDIAS · **Status:** Draft for approval. No code has been written. · **Date:** 22 Nov 2026
**Repo:** `github.com/itsmearyanabc/CallingAgex` (currently empty, **public**. Make it private before any code or config lands.)

**Legend used throughout**
- ✅ **VERIFIED**: stated in the provider's published docs or OpenAPI spec.
- ⚠️ **DOC CONFLICT**: the docs contradict themselves.
- ❓ **UNKNOWN**: not documented. Must be confirmed with the provider.
- 💡 **RECOMMENDATION**: my engineering decision.
- ⚖️ **LEGAL**: must be confirmed by Indian telecom or data-protection counsel. This is not legal advice.

---

## 0. Executive summary (read this first)

1. **HumanAwaaz's public API is small:** 8 operations. It is built around *agents* and *dispatch jobs*. It is **not** a reseller or white-label API. It has **no** sub-accounts, **no** webhooks, **no** agent creation, **no** recipient or variable API, **no** balance API, **no** recording URLs and **no** documented rate limits.
2. Because of this, Calling Agex's AI module must start as a **managed-service model**: ARMEDIAS staff create and configure each customer's agent in HumanAwaaz Studio, then *link* it to the customer's organization in our admin panel. Customers run campaigns, view calls, transcripts and analytics, and manage credits. They **cannot** self-build agents until the provider exposes agent APIs.
3. **One master API key** for the whole platform. It is held only on our backend. All tenant isolation is our responsibility.
4. **One shared prepaid minute pool** at the provider. We **must** run our own credit ledger with reservations. Otherwise one customer can drain minutes that belong to everyone.
5. **Results arrive only by polling**, so we need a background worker that syncs dispatch jobs and calls.
6. **The IVR module cannot be designed concretely** until you share that provider's docs. I have defined the adapter contract it must fit.
7. **Compliance is the biggest business risk, bigger than any technical risk.** TRAI's commercial-communication rules (DLT registration, 140/1600 number series, consent, DND) apply to automated and AI calls. **Which number series HumanAwaaz calls from is the most important unanswered question.**
8. **Recommended stack:** one TypeScript codebase on the Hostinger VPS, running an **API process** and a **worker process**. It uses Supabase Postgres + Auth with RLS, a Postgres-backed job queue (pg-boss, so no Redis), a React SPA, Docker Compose, Caddy and GitHub Actions. Upgrade Supabase to **Pro before the first paying customer**, because the free tier pauses and has no backups.

---

## 1. API documentation audit — HumanAwaaz (AI Voice)

**Pages audited (all read):** overview, authentication, quickstart, call-lifecycle, minutes-billing, recipients-context, integration-guide, dos-and-donts, `openapi.json` (OpenAPI 3.1, v1.0.0), plus all 8 API-reference pages. The site index (`llms.txt`) lists no other pages. Pages for webhooks, errors, rate limits, campaigns and agents **do not exist**.

### 1.1 Global facts
| Item | Finding | Status |
|---|---|---|
| Base URL | `https://voiceapi.humanawaaz.com` | ✅ |
| Auth | `Authorization: Bearer vk_...` (HTTP bearer) | ✅ |
| Keys | **One key per account.** Regenerating it immediately invalidates the old key. Keys are created in Studio. | ✅ |
| Scopes / sub-accounts | None | ✅ (absent) |
| Clerk JWT auth | Accepted on the same endpoints. This is for the provider's own Studio. We will not use it. | ✅ |
| Error shape | `{ "detail": string \| { "code", "message" } }` | ✅ |
| Known error codes | `no_minutes` (HTTP 402). `name_taken` is mentioned but not tied to any endpoint. | ✅ / ❓ |
| Pagination | Cursor-based (`cursor` → `next_cursor`) on calls list only. No page-size parameter. | ✅ |
| Time window | Calls list `days`: default 30, **max 93** | ✅ |
| Rate limits | Not documented | ❓ |
| Idempotency | No key or header. Starting a dispatch while one is running *returns the existing job*. | ✅ |
| Webhooks | **Not supported or documented.** Polling only, at 5–10 s per the provider's guidance. | ✅ (absent) |
| Phone format | E.164 strict (`+919876543210`). The API does **not** auto-add +91. | ✅ |

### 1.2 Endpoint capability matrix
| # | Method & path | Purpose | Inputs | Response | Errors documented | Needed by us | Depends on |
|---|---|---|---|---|---|---|---|
| 1 | `GET /rasen/agents` | List all agents on our account | none | `{agents: Agent[]}` | 401 | **Yes**: admin linking of agents to tenants, plus periodic state sync | key |
| 2 | `GET /rasen/agents/{agent_id}` | Agent detail | path `agent_id` | `Agent` | 401, 404 | **Yes**: verify the agent is `live` before dispatch | 1 |
| 3 | `GET /rasen/agents/{agent_id}/calls` | Call history, newest first | `days` (1–93), `to_number` (E.164), `cursor` | `{calls: Call[], next_cursor}` | none | **Yes, critical**: the main sync source | 1 |
| 4 | `POST /rasen/agents/{agent_id}/calls` | Start bulk dispatch | body `numbers: string[]` (required, nothing else) | `DispatchJob` | 402 `no_minutes` | **Yes, critical** | 2 (agent must be `live`), minutes > 0 |
| 5 | `GET /rasen/agents/{agent_id}/dispatch` | Current dispatch job | path | `{job: DispatchJob \| null}` | none | **Yes**: progress polling | 4 |
| 6 | `POST /rasen/agents/{agent_id}/dispatch/stop` | Cancel the active job (in-progress calls continue) | path | `{job}` | none | **Yes**: campaign pause/stop, plus our credit-exhaustion kill switch | 4 |
| 7 | `POST /rasen/agents/{agent_id}/test-call` | Single call, optional `name` context | `number` (req), `name` (opt) | `{}` (**no call_id returned**) | none | **Yes**: "test my agent" button (rate-limited by us) | 2 |
| 8 | `GET /rasen/calls/{call_id}` | Full call detail | path `call_id` | `Call` | 404 | **Yes**: transcript and summary fetch | 3 |
| — | `GET /rasen/bootstrap` | Agents, numbers and minutes in one call | — | contains `minutes.minutes_left` | — | **Would be very useful** (balance) | ⚠️ Appears **only** in the frontend guide, not in OpenAPI. Unconfirmed. |
| — | `POST /rasen/agents/{id}/sync` | "Sync recipients before bulk calls" | — | — | — | ❓ Possibly needed before #4 | ⚠️ Appears only in the guide. Unconfirmed. |

**Schemas (✅):**
- `Agent { agent_id, name, state: draft|live|paused, language: english|hindi|hinglish, gender: female|male, phone_number|null, created_at }`
- `Call { call_id, agent_id, to_number, status: string (no enum in schema; lifecycle page says answered|no_answer|busy|failed), duration_seconds|null (talk time, null if unanswered), created_at, summary|null, transcript|null (speaker-labelled text) }`
- `DispatchJob { agent_id, state: running|done|stopped|error, total, dispatched, failed, started_at, finished_at }`. **No job ID. No per-number results.**

### 1.3 Lifecycle & billing rules (✅ unless marked)
- One dispatch job **per agent** at a time. Calls go out "a few at a time" and the pace cannot be controlled.
- Per-call final status values: `answered`, `no_answer`, `busy`, `failed`. In-progress call states are not documented.
- The diagram shows "retry later" for no-answer and busy. ❓ It is unclear whether the provider retries automatically, how many times, and when. **This matters a lot:** if the provider retries and we also retry, contacts get duplicate calls.
- **Billing: only answered calls consume minutes, billed per minute rounded up** (3m10s = 4 min). Unanswered, busy and failed calls are free.
- If the balance hits 0 during a dispatch, in-progress calls finish, no new dials happen, and the job ends with state `done` (**not** `error`). We must detect this case ourselves.
- Recharge is manual, by email or WhatsApp to the provider. No top-up API. The balance "can lag by a few minutes".
- ⚠️ The docs say the balance appears in dispatch and call-list responses, but the schemas have no such field.

### 1.4 Recipients & context
- ✅ Recipient rows, with arbitrary columns used as agent context and fields written back after calls, exist **only in Studio** (CSV/Excel upload).
- ✅ The API dispatch body accepts **phone numbers only**. The only per-call context field is `name` on test-call.
- **Consequence:** a customer cannot pass "amount_due = ₹4,500" per contact through the API. For personalised campaigns, ARMEDIAS ops would have to upload the CSV in Studio, or the provider must add a variables field. ❓ **Top-priority question for the provider.**
- ✅ Extracted post-call fields (written back to Studio rows) are **not exposed by any endpoint**.

### 1.5 Gaps & provider limitations (all ❓, to raise with HumanAwaaz)
1. Sub-accounts or multiple keys per account (for blast-radius isolation)
2. Agent CRUD and publish/pause via API
3. Recipient or variable passing via API. Confirm whether `/sync` and `/bootstrap` are supported.
4. Webhooks with signature verification
5. Balance endpoint and usage/invoice export with per-call billed minutes
6. Rate limits, concurrency per account and agent, max `numbers` per dispatch, daily caps
7. Retry policy for no-answer and busy, max call duration, ring timeout
8. Full error-code catalogue (non-live agent, invalid number, unknown agent)
9. `call_id` returned from test-call and dispatch, so calls can be matched to requests
10. A dispatch job ID, or per-number dispatch results
11. Recording audio URLs, plus retention and deletion of transcripts on their side
12. **Caller ID / number series** used for outbound calls (140xx / 1600xx / 10-digit?) and who holds DLT registration
13. Data residency and sub-processors (where transcripts and audio are processed), plus a DPA
14. SLA, uptime, versioning and changelog policy, deprecation notice period
15. Written **reseller/white-label authorization**, and whether end customers may know the underlying vendor
16. Provider stability. The contact channel is a Gmail address and a WhatsApp community. 💡 Treat the provider as replaceable (this is what the adapter layer is for) and keep a minimum-balance float.

---

## 2. API documentation audit — IVR provider

**Status: not started. Waiting for the documentation.** Nothing is assumed. Once I have the docs, I will produce the same matrix and confirm or deny each of these:
- Auth model and sub-accounts
- Single-call and bulk APIs
- IVR flow definition (API or dashboard)
- DTMF capture
- Pre-recorded audio upload vs TTS
- Callbacks/webhooks
- Call statuses
- Billing events (attempt vs connect vs pulse)
- Caller ID / DLT handling
- Rate limits
- Reports API

The note "₹0.06 per call" needs clarifying: per attempt, per connected call, or per pulse?

---

## 3. AI Voice vs IVR capability comparison

| Capability | HumanAwaaz (AI) | IVR provider |
|---|---|---|
| Auth | ✅ single bearer key | ❓ |
| Sub-accounts | ✅ none | ❓ |
| Outbound single call | ✅ test-call (no call_id) | ❓ |
| Bulk outbound | ✅ dispatch job per agent | ❓ |
| Inbound | ❓ (marketing says yes; no API surface) | ❓ |
| Flow/agent config via API | ✅ no (Studio only) | ❓ |
| Per-call variables | ✅ no (only `name` on test-call) | ❓ |
| DTMF / keypress capture | n/a | ❓ |
| Webhooks | ✅ none | ❓ |
| Call status | ✅ answered / no_answer / busy / failed | ❓ |
| Transcript / summary | ✅ yes | n/a (likely) |
| Recording audio | ✅ not exposed | ❓ |
| Billing unit | ✅ answered-minute, rounded up | ❓ (per call: attempt or connect?) |
| Balance API | ✅ none | ❓ |
| Rate limits | ❓ | ❓ |

---

## 4. Proposed system architecture

### 4.1 Principles
- **Modular monolith.** One repo and one deployable image, run as two processes (`api`, `worker`). No microservices.
- **Provider adapters** behind one interface. The domain code never imports a provider SDK directly.
- **Supabase** handles Postgres, Auth and Storage. **Our backend is the only thing that talks to providers.**
- **The database is the source of truth.** Queue jobs live in the same Postgres (pg-boss), so state changes and enqueues can be transactional.

### 4.2 Architecture diagram
```mermaid
flowchart LR
  subgraph Client
    SPA[Customer App<br/>app.callingagex.armedias.com]
    ADM[Admin Console<br/>same SPA, /admin, staff role]
    MKT[Marketing site<br/>callingagex.armedias.com]
  end

  subgraph VPS[Hostinger VPS — Docker Compose]
    CADDY[Caddy<br/>TLS + reverse proxy + static files]
    API[API process<br/>Fastify + TypeScript]
    WRK[Worker process<br/>pg-boss consumers + schedulers]
    KUMA[Uptime Kuma]
  end

  subgraph Supabase
    AUTH[Supabase Auth]
    PG[(Postgres<br/>RLS + ledger + pg-boss)]
    ST[(Storage<br/>CSV uploads, exports)]
  end

  subgraph Providers
    HA[HumanAwaaz API]
    IVR[IVR Provider API]
  end

  SPA -->|JWT| CADDY --> API
  SPA -->|login| AUTH
  ADM --> CADDY
  MKT --> CADDY
  API --> PG
  API --> ST
  API -. verify JWT .-> AUTH
  WRK --> PG
  WRK -->|adapters, master keys| HA
  WRK --> IVR
  IVR -. webhooks if supported .-> CADDY
  KUMA --> CADDY
```

### 4.3 Provider adapter contract (💡)
Each provider implements one interface and declares its **capabilities**. The UI and domain layer check those capabilities instead of hard-coding provider names.

```
capabilities(): { bulkDispatch, singleCall, perCallVariables, webhooks, transcripts,
                  recordings, agentManagement, balanceQuery, dtmf, inbound }
listAgents() / getAgent(id)
startBatch(agentRef, numbers[], vars?) -> ProviderBatchRef
getBatchStatus(ref) / stopBatch(ref)
placeSingleCall(agentRef, number, vars?)
listCalls(agentRef, since, cursor) -> NormalizedCall[]
getCall(providerCallId) -> NormalizedCall
parseWebhook(headers, body) -> NormalizedEvent[]   // optional
getBalance()                                       // optional
```
**Normalized call status** (our enum): `queued → dialing → answered | no_answer | busy | failed | canceled`, with `billable_units` computed by a per-provider **billing rule** module (HumanAwaaz: `ceil(duration_seconds/60)` when answered, else 0).

Adding a new provider means one adapter, one billing rule and a capabilities row. Nothing else changes.

### 4.4 Key flows

**Campaign run (AI):**
1. The customer uploads contacts and creates a campaign. They pick one of their linked agents.
2. Validation runs: E.164 normalisation (server-side +91), dedupe, suppression and DND list, calling-window check, agent `live` check (endpoint #2).
3. **Credit reservation:** an atomic DB function places a hold for `recipients × expected_minutes × rate`. The campaign starts only if the hold succeeds.
4. The worker splits recipients into **chunks** (e.g. 50; tune once limits are known). Per agent, it sends one chunk at a time to `POST /calls`, because the provider allows one job per agent.
5. The poller reads `/dispatch` every 10 s while a job is running, and `/calls?days=1` with cursor paging to ingest calls.
6. Each ingested call is matched to a campaign recipient by `(agent, to_number, created_at ≥ chunk_sent_at)`. Calls are upserted by `provider_call_id`.
7. **Settle:** each answered call posts a ledger debit (billable minutes) and releases the matching share of the hold.
8. When the job is `done`, the next chunk goes out. On campaign completion, leftover hold is released.
9. **Kill switches:** if the customer's available balance drops below the threshold, or the platform pool is low, call `dispatch/stop`.

---

## 5. Multi-tenant model & database schema

### 5.1 Isolation strategy
1. **Every tenant-owned row has `organization_id NOT NULL`**, indexed, and is the leading column in composite indexes.
2. **RLS enabled on every table**, with the policy `organization_id IN (SELECT organization_id FROM org_members WHERE user_id = auth.uid())`, implemented as a `SECURITY DEFINER` helper `is_member(org_id, min_role)` for speed.
3. **The backend uses the service role only in the worker.** The API forwards the user's JWT to Postgres (RLS applies) for reads, and calls narrowly scoped `SECURITY DEFINER` RPCs for writes that touch money (reserve, settle). Defense in depth: even if a backend query forgets a filter, RLS blocks it.
4. **Provider resources are owned by exactly one org** (`provider_agents.organization_id`, unique). This matters for HumanAwaaz because calls are listed per agent: owning the agent means owning its calls. **Agents must never be shared across tenants.**
5. Ledger tables are **INSERT-only**. `UPDATE` and `DELETE` are revoked from all roles, including authenticated users. Corrections are made with reversing entries.
6. Automated **tenant-isolation tests** in CI: user A attempts to read and write every table belonging to org B, and every attempt must fail.

### 5.2 Schema (Postgres)
Conventions: `id uuid pk default gen_random_uuid()`, `created_at timestamptz default now()`, money in **integer paise** (`bigint`), and durations in seconds.

**Identity & tenancy**
| Table | Key columns | Notes |
|---|---|---|
| `organizations` | id, name, slug unique, status (`active\|suspended\|closed`), timezone default 'Asia/Kolkata', dlt_entity_id null, gstin null, created_at | Tenant root |
| `profiles` | id = auth.users.id, full_name, phone, is_platform_staff bool | 1:1 with Supabase user |
| `org_members` | org_id, user_id, role (`owner\|admin\|manager\|agent\|viewer`) | PK(org_id, user_id); idx(user_id) |
| `invitations` | org_id, email, role, token_hash, expires_at, accepted_at | unique(org_id, email) where not accepted |
| `org_settings` | org_id pk, calling_window_start/end, max_concurrent_campaigns, low_balance_threshold, data_retention_days, recording_disclosure_ack bool, json extra | |

**Providers**
| Table | Key columns | Notes |
|---|---|---|
| `providers` | id, code (`humanawaaz`, `ivr_x`), kind (`ai_voice\|ivr`), capabilities jsonb, status | Platform-level, staff only |
| `provider_accounts` | id, provider_id, label, credential_ref (env var name, **never the secret**), cost_per_unit_paise, unit (`minute\|call`), is_default | Supports a 2nd key or account later |
| `provider_agents` | id, organization_id, provider_account_id, external_agent_id, name, state, language, phone_number, last_synced_at | **unique(provider_account_id, external_agent_id)**. One org per agent. |

**Contacts & compliance**
| Table | Key columns | Notes |
|---|---|---|
| `contacts` | org_id, phone_e164, name, attributes jsonb, consent_status, consent_source, consent_at, opted_out_at | unique(org_id, phone_e164) |
| `contact_lists` / `contact_list_members` | org_id, list_id, contact_id | |
| `suppression_list` | org_id null (null = platform-wide), phone_e164, reason (`opt_out\|dnd\|complaint\|manual`) | checked before every dispatch |
| `consent_records` | org_id, contact_id, purpose, method, evidence_ref, captured_at, withdrawn_at | Supports DPDP and TRAI consent evidence |

**Campaigns & calls**
| Table | Key columns | Notes |
|---|---|---|
| `campaigns` | org_id, module (`ai\|ivr`), provider_agent_id, name, status (`draft\|scheduled\|running\|paused\|completed\|canceled\|failed`), schedule_at, window jsonb, created_by, totals cache | |
| `campaign_recipients` | org_id, campaign_id, contact_id, phone_e164, status (`pending\|queued\|dispatched\|answered\|no_answer\|busy\|failed\|skipped`), attempt_count, chunk_id, call_id null | **unique(campaign_id, phone_e164)** for duplicate prevention |
| `dispatch_chunks` | org_id, campaign_id, provider_agent_id, numbers_count, sent_at, provider_job_state, finished_at, idempotency_key unique | Our substitute for a provider job ID |
| `calls` | org_id, module, provider_id, provider_agent_id, campaign_id null, recipient_id null, provider_call_id, to_number, direction, status, duration_seconds, billable_units, started_at, summary, transcript (text, or a storage ref if large), raw jsonb | **unique(provider_id, provider_call_id)**; idx(org_id, created_at desc), idx(org_id, campaign_id) |
| `call_events` | org_id, call_id, type, payload, created_at | Status history and audit |

**Money**
| Table | Key columns | Notes |
|---|---|---|
| `wallets` | org_id pk, balance_paise, held_paise, version | **A cache only**, updated inside the same transaction as ledger inserts. `CHECK (balance_paise - held_paise >= 0)` unless overdraft is allowed. |
| `ledger_entries` | id, org_id, entry_type (`topup\|usage\|refund\|adjustment\|reversal`), amount_paise (signed), units, unit_type, rate_paise, provider_cost_paise, ref_type, ref_id, idempotency_key **unique**, created_by, created_at | **Immutable**. Balance = SUM. |
| `credit_holds` | id, org_id, campaign_id, amount_paise, status (`active\|settled\|released`), expires_at | Reservations |
| `payments` | org_id, gateway, gateway_ref unique, amount_paise, status | For later (Razorpay etc.) |
| `plans`, `subscriptions` | placeholders: plan code, limits jsonb, period | Pricing decided later |
| `provider_usage_daily` | provider_account_id, date, our_units, provider_units null, discrepancy | Reconciliation |
| `platform_pool` | provider_account_id, last_known_balance_units, recorded_at, source (`manual\|api`) | Shared minute pool tracking |

**Platform**
| Table | Notes |
|---|---|
| `api_keys` | Customer API keys (phase 2). Store a SHA-256 hash plus prefix only, with scopes and last_used_at. |
| `outbound_webhooks` | Customer-facing webhooks (phase 2), with an HMAC secret |
| `notifications` | org_id, user_id null, type, payload, read_at |
| `audit_logs` | org_id null, actor_id, action, target_type, target_id, ip, user_agent, diff jsonb. Insert-only. |
| `idempotency_keys` | org_id, key, request_hash, response, created_at. TTL 24 h. |

### 5.3 ER diagram
```mermaid
erDiagram
  organizations ||--o{ org_members : has
  profiles ||--o{ org_members : joins
  organizations ||--|| org_settings : has
  organizations ||--|| wallets : has
  organizations ||--o{ ledger_entries : records
  organizations ||--o{ credit_holds : reserves
  organizations ||--o{ provider_agents : owns
  providers ||--o{ provider_accounts : has
  provider_accounts ||--o{ provider_agents : hosts
  organizations ||--o{ contacts : owns
  contacts ||--o{ consent_records : evidences
  organizations ||--o{ campaigns : runs
  provider_agents ||--o{ campaigns : used_by
  campaigns ||--o{ campaign_recipients : targets
  campaigns ||--o{ dispatch_chunks : split_into
  campaign_recipients ||--o| calls : results_in
  provider_agents ||--o{ calls : made
  calls ||--o{ call_events : logs
  calls ||--o{ ledger_entries : charged_by
  organizations ||--o{ audit_logs : audited
```

---

## 6. Backend module breakdown

```
src/
  app/            http server, auth middleware (Supabase JWT verify), error mapper, zod validation
  modules/
    orgs/         orgs, members, invitations, roles (RBAC matrix)
    contacts/     CSV import (stream-parse, validate, E.164 normalise), lists, suppression, consent
    agents/       linked agents (admin link/unlink), state sync
    campaigns/    lifecycle state machine, scheduling, chunking, pause/stop
    calls/        ingestion, matching, history, details, exports
    billing/      wallet, reserve/settle/release RPCs, top-ups, reconciliation
    analytics/    aggregate queries / materialized views
    notifications/ in-app + email (low balance, campaign done, failures)
    admin/        staff console APIs: tenants, agent linking, pool balance, adjustments
    audit/        audit writer
  providers/
    core/         interface, normalized types, capability flags, billing-rule interface
    humanawaaz/   http client, mapper, billing rule, poller
    ivr_<name>/   (after docs)
  jobs/           pg-boss job definitions: campaign.tick, chunk.dispatch, dispatch.poll,
                  calls.sync, agents.sync, holds.expire, recon.daily, retention.purge
  lib/            http client (timeouts, retry w/ jitter, circuit breaker), logger (pino), crypto, phone
```

| Concern | Decision (💡) |
|---|---|
| **API keys** | The provider master key lives in the VPS `.env` (mode 600, root-owned, Docker secret), never in the DB, git or frontend. Only the worker container gets provider keys; the API container does not. Rotation runbook: regenerate in Studio → update env → restart worker. This involves seconds of downtime because the old key dies immediately. |
| **Master key vs per-customer keys** | *Master key (our case):* every tenant shares one key and one minute pool. Isolation comes from our agent-ownership mapping and credit ledger. Blast radius is the whole platform, so protect the key carefully. *Per-customer keys (if the provider adds sub-accounts later):* store them encrypted in Postgres using app-level AES-256-GCM, with the KEK in env (or Supabase Vault). `provider_accounts` is already modelled for this. |
| **Validation** | zod on every route. Phone normalisation is server-side. CSV max size and row caps apply. |
| **Background jobs** | pg-boss on Supabase Postgres, with singleton keys (`dispatch:{agent_id}`) so only one dispatcher runs per agent. Cron-style schedules live in pg-boss. |
| **Retries** | Exponential backoff with jitter on 5xx and timeouts. **Never auto-retry `POST /calls` after a timeout** without first reading `GET /dispatch`, because the job may have started. Do not retry 4xx. |
| **Idempotency** | `Idempotency-Key` header on our mutating APIs. Unique `dispatch_chunks.idempotency_key`. Ledger `idempotency_key` = `usage:{provider}:{call_id}`, so a call can never be charged twice. |
| **Duplicate-call prevention** | unique(campaign_id, phone) · platform rule: the same number cannot be in two *running* campaigns of the same org · per-agent singleton dispatcher · retry campaigns only via an explicit "re-call no-answers" action, until the provider's own retry policy is known. |
| **Rate limiting** | Our API: per-user and per-org token bucket (Postgres or in-memory, since there is one instance). Outbound to the provider: a global concurrency cap (e.g. 4 in-flight HTTP calls) and polling no faster than every 10 s per agent. |
| **Timeouts** | 10 s connect / 30 s total. Circuit breaker opens after N failures, and dispatch pauses with a status banner. |
| **Status sync** | While a campaign runs: `/dispatch` + `/calls?days=1` every 10 s. Afterwards: a 15-minute sweep for 24 h (late transcripts), then nightly. |
| **Webhooks (inbound)** | HumanAwaaz has none. For the IVR provider, if supported: a public `/webhooks/{provider}` endpoint verifies the signature (or a secret URL token plus IP allow-list), stores the raw event first, then processes it asynchronously and idempotently. |
| **Logging** | pino JSON with request_id and org_id. Redact phone numbers to the last 4 digits and never log transcripts. logrotate handles retention. |
| **Errors** | Typed domain errors map to `{code, message}`. Provider `no_minutes` becomes a **platform-pool alert to staff**, not a customer-facing message, because it means *our* pool is empty. |
| **Reconciliation** | Daily job: sum our `billable_units` per provider account and compare with the provider's balance delta (manual entry until a balance API exists). Flag differences above 2%. |

---

## 7. Frontend functional specification

Roles: **owner** (all, billing, delete org) · **admin** (all except ownership transfer and org deletion) · **manager** (campaigns, contacts, view calls) · **agent** (view calls, place test calls) · **viewer** (read-only). Platform **staff** use a separate `/admin` area.

| Page | Purpose & components | Data / APIs | Actions & permissions | Edge cases |
|---|---|---|---|---|
| **1 Dashboard** | KPIs (calls today, answer rate, minutes used, balance), active campaigns, recent calls, alerts | `GET /analytics/summary`, `/campaigns?status=running`, `/wallet` | all roles view | Empty org, low balance banner, provider outage banner |
| **2 AI Voice Agents** | List of linked agents: name, language, state, phone number, last sync; "Test call" | `GET /agents`, `POST /agents/:id/test-call` | view all; test call: manager+ | No agents yet ("Contact us to set up your agent"); agent `draft` or `paused` disables calling; test-call has no call_id, so it shows as "Pending" until sync matches it |
| **3 Create Campaign** | Wizard: module → agent → audience (list or upload) → schedule and window → compliance confirmation → cost estimate → launch | `POST /campaigns`, `POST /campaigns/:id/estimate`, `POST /campaigns/:id/start` | manager+ | Insufficient credits, agent busy with another campaign (queued), numbers suppressed, outside calling window, duplicates removed (with counts shown) |
| **4 Bulk Calling** | Campaign list plus a live progress view (total, dispatched, answered, failed) with pause, resume, stop | `GET /campaigns`, `/campaigns/:id/progress`, `POST pause/stop` | manager+ to control | Stop doesn't end calls already in progress; balance-exhausted auto-pause; provider `error` state |
| **5 IVR Calling** | Defined after the IVR docs (flows, audio, DTMF reports) | TBD | TBD | TBD |
| **6 Call History** | Filterable table (date, campaign, agent, status, number, duration), CSV export | `GET /calls?cursor=` | all roles; export: manager+ | 93-day provider window (we keep our own copy longer); large exports run as an async job |
| **7 Call Details** | Metadata, status timeline, billable minutes, links to campaign and contact | `GET /calls/:id` | all roles | Transcript still null (late) shows "processing"; deleted contact |
| **8 Transcripts & Summaries** | Speaker-labelled transcript viewer, summary, search within a transcript, copy/export | `GET /calls/:id/transcript` | role-gated (viewer may be masked, per org setting) | PII masking option; retention-expired transcripts show "purged" |
| **9 Analytics** | Answer rate, minutes, outcomes by campaign, agent, day, hour; cost (credits) trend | `GET /analytics/*` (materialized views) | manager+ | Timezone is the org's tz; partial data during sync |
| **10 Contacts** | Lists, CSV import with column mapping and validation report, consent fields, opt-out, suppression | `/contacts`, `/lists`, `/imports`, `/suppression` | manager+ edit | Invalid numbers, duplicates, 10-digit → +91, large files run via a background job, consent missing |
| **11 Credits & Usage** | Balance, held, available; ledger table; usage by campaign; top-up (manual at first: "request top-up"); invoices later | `GET /wallet`, `/ledger`, `/usage` | owner/admin | Holds explanation, negative-adjustment entries, reconciliation corrections |
| **12 Team** | Members, roles, invites, remove | `/members`, `/invitations` | owner/admin | Last-owner protection, expired invites |
| **13 Integrations** | Phase 2: customer API keys, outbound webhooks, CRM (Zoho/HubSpot/Sheets) | `/api-keys`, `/webhooks` | owner/admin | Key shown once; secret rotation |
| **14 Account Settings** | Org profile, timezone, calling window, retention, DLT entity ID, compliance acknowledgements, profile/password | `/org`, `/settings` | owner/admin (org); self (profile) | Changing retention triggers a purge preview |
| **Admin (staff)** | Tenants, link HumanAwaaz agents to org, manual top-ups and adjustments, pool balance entry, reconciliation, suspend org, audit search | `/admin/*` | `is_platform_staff` only, with MFA required | Agent already linked elsewhere is rejected |

---

## 8. Billing & usage accounting

### 8.1 Metering rules
| Event | HumanAwaaz provider cost (✅ docs) | Our ledger |
|---|---|---|
| Answered, any duration | `ceil(duration_seconds/60)` minutes × ₹2.50 | usage entry: units = ceil minutes, `provider_cost_paise` = units × 250 |
| no_answer / busy / failed | ₹0 | no usage entry; status recorded only |
| Disconnected mid-call / partial | Billed by talk time (answered) | same as answered |
| `duration_seconds` null but status answered | ❓ | flag for review; don't charge until resolved |
| Provider discrepancy | — | adjustment entry after reconciliation |

IVR rules are to be defined after its docs (attempted vs connected vs pulse).

💡 The ledger records **both** the provider cost and the customer charge on every entry. Pricing can be anything later (per-minute, per-second, bundles), and margin reporting is automatic.

### 8.2 Preventing calls without credits; concurrency
- **`reserve_credits(org, campaign, amount)`** is a Postgres function that runs `SELECT ... FOR UPDATE` on the wallet row. It checks `balance − held ≥ amount`, inserts the hold and updates `held` in one transaction. Concurrent campaign launches serialize on the row lock, so double-spending is impossible.
- Hold size is estimated as `answerable_recipients × est_minutes (org setting, default 2) × rate`. 💡 **Reserve per chunk, not per campaign.** This avoids locking a whole wallet for a 10k-contact list, and a chunk can't start without its hold.
- **`settle_call(call)`** is idempotent on `call_id`. It inserts the usage entry, reduces the hold and balance, and releases the remainder when the chunk finishes.
- **Overrun protection:** calls can run longer than estimated. If `available < threshold`, the worker calls `dispatch/stop`. Small negative balances are possible because in-progress calls finish. Policy: allow them, then block new campaigns until topped up.
- **Platform pool guard:** the worker tracks the estimated provider balance (manual entries minus our metered usage) and alerts staff at X minutes remaining. It refuses new chunks below a floor, so customers see "temporarily unavailable" instead of a provider 402.
- **Holds expire** after 24 h via a sweeper job, in case of crashes.

### 8.3 Reconciling provider invoices
1. Daily: our `SUM(units)` per provider account vs the provider balance delta (from staff entry or a future API).
2. Monthly: match the provider invoice against `provider_usage_daily`. Differences become `adjustment` entries on the **platform** books (not on customers) unless they're traced to a specific call.
3. Ask the provider for a per-call billing export (❓), which would enable call-level reconciliation.

---

## 9. Security & compliance checklist (India)

### 9.1 ⚖️ Legal / regulatory. Confirm with counsel; do not treat as settled.
| Area | What I understand applies | Who is responsible | Engineering safeguard |
|---|---|---|---|
| **TRAI TCCCPR 2018 (as amended, incl. 2025 amendments)** | Commercial voice calls, *including automated, robo and AI calls*, fall under the commercial-communication regulations. Senders (Principal Entities) must be registered on an operator DLT platform. Promotional calls are expected from the **140-series** and service/transactional calls from the **1600-series**. Unregistered senders using 10-digit numbers for commercial calls face disconnection and blacklisting under TRAI's 2024 directives. | Customer (as PE) + provider (number origination) + Calling Agex (as aggregator/platform, possibly a registered telemarketer). **Our role must be clarified by counsel.** | Store each org's DLT entity ID; require a compliance declaration at onboarding and at each campaign launch; block promotional campaigns without DLT details |
| **Caller ID** | Must display the registered series or header. | Provider / operator | ❓ Get HumanAwaaz's number series in writing |
| **Consent & DND (NCPR)** | Promotional calls to DND-registered numbers need recorded consent. DLT has a digital-consent framework. Opt-out requests must be honoured. | Customer (consent), DLT/operator (scrubbing) | Consent fields on contacts, suppression list, one-click opt-out, platform-wide complaint suppression, optional DND scrub integration later |
| **Calling hours** | Time-of-day restrictions exist for promotional communication. Verify the exact window. | Customer + platform | Org and campaign calling windows enforced by the worker in IST |
| **DPDP Act 2023 + DPDP Rules 2025** | Rules notified Nov 2025 with phased commencement, most obligations ~18 months later. For contact lists the **customer is the Data Fiduciary, Calling Agex is a Data Processor**, and HumanAwaaz/IVR are sub-processors. For our own users we are the Fiduciary. Obligations include notice and consent, security safeguards, breach notification (to the Board and affected people), erasure on purpose completion, and grievance redressal. | Shared | DPA in customer T&Cs, DPAs with providers, breach-response runbook, retention/purge jobs, data export and deletion per contact and per org, privacy notice |
| **Call recording / AI disclosure** | No general Indian statute found that mandates disclosure for all business calls, but DPDP consent/notice principles and TRAI fairness expectations make disclosure prudent. | Customer + platform | Agent scripts must open with an AI/recording disclosure (enforced at agent-setup review by ops) |
| **Sector rules** | RBI (lending/collections calling-hour and conduct rules), IRDAI, SEBI impose extra conduct rules on regulated customers. | Customer | Industry field at onboarding; flag regulated sectors |
| **GST & invoicing** | 18% GST on SaaS services; tax invoices needed | ARMEDIAS | `payments`/invoices table, GSTIN on org |

### 9.2 Engineering security checklist (💡)
- [ ] Repo private. Secret scanning enabled. No secrets in git, using `.env.example` only.
- [ ] Provider keys only in the worker container's env. Rotation runbook documented.
- [ ] RLS on 100% of tables, plus CI isolation tests.
- [ ] Ledger insert-only (revoke UPDATE/DELETE); `audit_logs` insert-only.
- [ ] MFA mandatory for platform staff and recommended for org owners (Supabase Auth TOTP).
- [ ] Staff actions (agent linking, credit adjustments) audited with reason codes.
- [ ] HTTPS everywhere, HSTS, strict CORS (app domain only), CSP on the SPA.
- [ ] Rate limits on login, invite, test-call, import and export.
- [ ] PII minimisation in logs (masked numbers, no transcripts).
- [ ] Retention policy per org (default e.g. 180 days for transcripts) with a purge job. Contact erasure cascades to transcripts.
- [ ] Encrypted backups. Restore drill quarterly.
- [ ] VPS hardening: SSH keys only, no root login, UFW (22/80/443), fail2ban, unattended security upgrades, Docker non-root users.
- [ ] Dependency scanning (Dependabot, free).

---

## 10. Infrastructure & deployment plan

| Component | Choice | Cost |
|---|---|---|
| Hosting | Existing Hostinger VPS. **Need its specs:** ≥2 vCPU / 4 GB RAM recommended. | existing |
| Runtime | Docker Compose: `caddy`, `api`, `worker`, `uptime-kuma` | free |
| Reverse proxy / SSL | **Caddy** (automatic Let's Encrypt). Use Nginx + certbot instead if Nginx already serves other ARMEDIAS sites. | free |
| Database / Auth / Storage | Supabase. **Free tier for development only.** It pauses after ~1 week of inactivity, has no automated backups and a 500 MB limit. **Move to Pro (~$25/month) before go-live.** Region: Mumbai (`ap-south-1`) for latency and data locality. | free → ~$25/mo |
| Queue | pg-boss on Supabase Postgres. No Redis needed. | free |
| Frontend | React + Vite SPA, built in CI and served as static files by Caddy | free |
| Marketing site | Static (Astro or plain HTML) at `callingagex.armedias.com` | free |
| Email | Supabase Auth SMTP via a free tier (Brevo/Resend) for invites and alerts | free tier |
| Monitoring | Uptime Kuma (self-hosted), pg-boss queue-depth checks, Sentry free tier (optional) | free |
| Logs | pino → Docker json-file with rotation; optional Grafana Loki later | free |
| Backups | Supabase Pro daily backups + nightly `pg_dump` from the VPS → encrypted (age) → off-site (Backblaze B2 / Google Drive, ~free) | ~₹0–100/mo |
| CI/CD | GitHub Actions: lint, typecheck, tests, RLS tests → build image → push to GHCR → SSH deploy (`docker compose pull && up -d`), with migrations run via the Supabase CLI | free |
| Environments | `local` (Supabase CLI locally), `staging` (second free Supabase project + `staging.app...` subdomain), `prod` | free |

**Domains:**
- `callingagex.armedias.com`: marketing site
- `app.callingagex.armedias.com`: customer app + `/admin`
- `api.callingagex.armedias.com`: backend, including `/webhooks/*`
- `status.callingagex.armedias.com`: Uptime Kuma public status page (optional)

DNS A records point to the VPS. Supabase Auth redirect URLs are restricted to the app domain.

---

## 11. Development roadmap

| Phase | Build | Depends on | Deliverables | Acceptance criteria | Tests | Risks |
|---|---|---|---|---|---|---|
| **0. Provider confirmation** (parallel, starts now) | Send the §1.5 questions to HumanAwaaz; get IVR docs; legal consult on TRAI/DLT role | — | Written answers, IVR audit, legal memo | Number series + DLT ownership known; reseller authorization in writing | — | Provider can't answer → AI module limited to non-promotional use cases |
| **1. Foundation** | Repo, monorepo layout, Docker, CI, Supabase projects, migrations tooling, logging, env management, VPS hardening, Caddy, domains | — | Deployed "hello" API + SPA on staging over HTTPS | CI green; deploy in one command; secrets not in repo | lint/type/unit pipeline | VPS shared with other sites causes port/resource conflicts |
| **2. Auth & multi-tenancy** | Supabase Auth, orgs, members, invites, RBAC, RLS on all tables, audit log, staff admin shell | 1 | Sign-up → create org → invite teammate; staff console | User A cannot access org B on any table/endpoint | **Automated RLS isolation suite**, role-matrix tests | RLS mistakes; performance of policy subqueries |
| **3. Provider layer + HumanAwaaz adapter** | Adapter interface, HTTP client (timeouts/retry/breaker), HumanAwaaz adapter, agent sync, admin "link agent to org", test-call | 2 | Staff links a real agent; customer sees it and places a test call | Test call placed and the resulting call ingested and shown | Contract tests against recorded fixtures; sandbox calls to staff numbers | Undocumented errors; test-call has no call_id (matching) |
| **4. Usage accounting** (before campaigns!) | Wallet, ledger, holds, reserve/settle RPCs, manual top-up (staff), platform pool tracker | 2 | Ledger UI + staff adjustments | Concurrent reservation test never overspends; settle is idempotent | Property/concurrency tests (parallel reservations), double-ingest test | Rounding mistakes; long-call overrun |
| **5. Contacts & compliance** | CSV import, normalisation, dedupe, lists, suppression, opt-out, consent fields, calling window | 2 | Import 10k rows with validation report | Invalid/duplicate/suppressed rows reported correctly | Parser fuzz tests; large-file test | Bad customer data; memory on big files (stream) |
| **6. AI campaigns** | Campaign state machine, chunker, per-agent singleton dispatcher, poller, call matching, credit kill switch, pause/stop | 3, 4, 5 | End-to-end campaign of 50 staff/test numbers | Every recipient ends in a terminal state; charges = Σ ceil(min); no duplicate dial; stop works | Integration tests with a **fake provider** simulating delays, `error`, 402, balance-zero `done`; one real small campaign | Matching ambiguity; provider auto-retry duplicates; unknown dispatch limits |
| **7. Customer dashboard** | Pages 1–4, 6–12, 14 | 3–6 | Usable MVP UI | All MVP flows work for each role; permission-denied states correct | E2E (Playwright) happy paths per role | Scope creep |
| **8. Analytics** | Materialized views, charts, exports | 6 | Analytics page + CSV exports | Numbers match raw call table | Query correctness tests | Supabase free-tier compute |
| **9. IVR module** | IVR adapter + IVR-specific UI | IVR docs, 3, 4 | Per audit | Per audit | Same pattern as 6 | Unknown until docs |
| **10. Security hardening** | Staff MFA, rate limits, CSP, retention purge, DPDP data export/delete, backup + restore drill, pen-test checklist | all | Security checklist signed off | Restore drill succeeds; purge verified | OWASP ZAP baseline scan (free) | — |
| **11. Production launch** | Supabase Pro, prod env, monitoring/alerts, runbooks (key rotation, provider outage, pool empty, breach) | 10 | Live at app.callingagex.armedias.com | 1–3 pilot customers run real campaigns for 2 weeks without manual DB fixes | Smoke tests post-deploy | Provider reliability |
| **12. Post-MVP** | Payment gateway self-serve top-ups, subscriptions, customer API + outbound webhooks, CRM integrations, inbound calls, second AI provider | 11 | — | — | — | — |

---

## 12. Technical risks & unresolved questions

### Risks (highest first)
1. **Regulatory exposure.** AI/automated commercial calls without DLT and the correct number series can lead to disconnection or blacklisting, and could hit ARMEDIAS's own numbers and reputation. *Mitigation:* Phase 0 legal + provider answers; compliance gating in product.
2. **Single provider with a thin API and informal support channels.** *Mitigation:* adapter layer, own data copy, minimum-balance float, a second AI provider evaluated post-MVP.
3. **Shared minute pool + manual recharge.** The whole platform stops if the pool hits 0. *Mitigation:* pool tracker, alerts, staff recharge SLA, refusing new chunks near the floor.
4. **No per-call variables via API.** Limits personalisation and self-serve. *Mitigation:* ask the provider; in the interim, ops-assisted Studio uploads for personalised campaigns.
5. **No webhooks / no job ID / no call_id on dispatch.** Call matching is heuristic. *Mitigation:* unique numbers per campaign and per running agent; one job per agent; reconcile by `(agent, number, time)`.
6. **Agent setup is manual.** This caps onboarding speed. *Mitigation:* treat it as a premium managed service at launch.
7. **Supabase free-tier pausing / no backups.** *Mitigation:* Pro before launch.
8. **Single VPS = single point of failure.** *Mitigation:* stateless containers, fast redeploy script, DB off-box in Supabase; accept this at MVP scale.

### Questions for you
1. IVR provider docs, and what "₹0.06 per call" covers.
2. Hostinger VPS specs and what else runs on it (other sites, Nginx/Apache, panel?).
3. Will customers' campaigns be **promotional, service, or both**? Which industries?
4. Do you have, or plan to get, DLT/telemarketer registration as ARMEDIAS?
5. Should customers know the underlying providers, or is it strictly white-label?
6. Is an ops-assisted ("we build your agent") onboarding acceptable for launch?
7. Payment collection at launch: manual invoices/UPI, or a Razorpay integration in MVP?
8. Any preferred frontend framework already used at ARMEDIAS? (Recommending React + Vite.)

---

## 13. MVP scope & implementation order

**MVP (AI Voice only. IVR follows when its docs are audited):**
1. Auth, orgs, team roles, RLS
2. Staff admin: create tenant, link HumanAwaaz agent, manual credit top-up, pool balance entry
3. Contacts: CSV import, suppression/opt-out, consent fields
4. AI campaigns: create → estimate → reserve → chunked dispatch → poll → settle; pause/stop
5. Call history, call details, transcripts, summaries
6. Credits & usage (wallet, ledger view)
7. Basic dashboard and analytics
8. Compliance gating (calling window, DLT declaration, disclosure acknowledgement)

**Explicitly out of MVP:** self-serve agent builder, payment gateway, customer API/webhooks, CRM integrations, inbound calls, recordings, IVR (until docs).

**Order:** Phase 0 (in parallel) → 1 → 2 → 3 → **4 before 6** (money correctness before dialling) → 5 → 6 → 7 → 8 → 10 → 11, then 9 (IVR) and 12.

---

## 14. Recommended architecture & why

**A modular TypeScript monolith (API + worker processes) on the existing Hostinger VPS, with Supabase (Postgres + Auth + RLS) as the system of record, a Postgres-backed job queue, a provider-adapter layer, and an immutable paise-denominated ledger with reservations.**

Why:
- **Cost:** the only new spend at launch is Supabase Pro (~$25/month). Queue, monitoring, SSL, CI and backups are all free or self-hosted. No Redis, no Kubernetes, no paid queue or observability SaaS.
- **Fits the provider reality:** HumanAwaaz has no webhooks, one key and a shared pool. That *requires* a trusted backend worker that polls, owns credentials and meters usage. A frontend-plus-Supabase-only design (edge functions) would struggle with long-running pollers and per-agent serialization.
- **Security:** secrets live only in the worker. RLS gives database-level tenant isolation even if application code has a bug. The ledger is append-only and every staff action is audited.
- **Reliability:** state lives in Postgres, so jobs survive restarts. Idempotency keys on chunks and ledger entries make retries safe, and singleton jobs prevent double-dialling.
- **Replaceable providers:** the capability-flag adapter means the IVR provider, a second AI provider, or HumanAwaaz's future webhooks/sub-accounts are additive changes, not rewrites.
- **Right-sized:** one codebase that Claude/AI agents can work on coherently. API and worker can later move to separate VPSs, and the queue can move to Redis/BullMQ, with no domain-code changes, if volume requires it.

**Awaiting your approval. No implementation will start until you confirm, and ideally until Phase 0 answers (provider questions, IVR docs, legal role) are in.**
