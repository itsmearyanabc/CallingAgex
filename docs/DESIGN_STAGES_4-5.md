# Calling Agex — Detailed Design: Stages 4–5

**Date:** 22 Nov 2026 · **Status:** Draft for approval (no code yet)
**Covers:** Stage 4 Agents (built in our panel) + HumanAwaaz adapter · Stage 5 Calling engine (contacts, campaigns, dispatch, polling, settlement, safety)
**Builds on:** [DESIGN_STAGES_1-3.md](DESIGN_STAGES_1-3.md) (schema `app`, `withUser`/`withService`, ledger functions `reserve_minutes` / `settle_usage` / `release_hold`)

**Legend:**
- ✅ means verified in HumanAwaaz docs (see [ARCHITECTURE_PLAN.md §1](ARCHITECTURE_PLAN.md)).
- ❓ means unknown, so the design takes the safe path.
- ⚖️ means legal confirmation needed.

---

## 0. Provider facts this design is built on

| # | Fact | Design consequence |
|---|---|---|
| F1 | ✅ Agents are read-only via API (`GET /rasen/agents`, `GET /rasen/agents/{id}`) | The customer builds the agent in our panel; staff create it in Studio and link the ID |
| F2 | ✅ Agent `state`: `draft \| live \| paused`; calling requires `live` | Agent sync job; campaigns block when the agent isn't live |
| F3 | ✅ Bulk = `POST /rasen/agents/{id}/calls {numbers[]}` → `DispatchJob`; **one job per agent**; a second start while running **returns the existing job** | Per-agent "lane" that sends one chunk at a time; detect "returned existing job" as *not accepted* |
| F4 | ✅ `DispatchJob` has **no job ID and no per-number results** (only `total`, `dispatched`, `failed`, `state`) | We create our own chunk ID and match calls back by `(agent, to_number, time)` |
| F5 | ✅ Results only by **polling** (no webhooks); provider suggests 5–10 s | Poll loop at 10 s per active agent |
| F6 | ✅ `GET /rasen/agents/{id}/calls`: newest first, `days` (≤93), `to_number`, `cursor`; no page-size, no "since" filter | Page until we pass the time cutoff; `to_number` filter for targeted checks |
| F7 | ✅ Call `status`: `answered \| no_answer \| busy \| failed`; `duration_seconds` null if unanswered; `transcript`/`summary` may be null | Normalized statuses; late-transcript sweep |
| F8 | ✅ Billing: answered only, `ceil(minutes)`; unanswered/busy/failed free | `billed_minutes = ceil(duration_seconds / 60)` |
| F9 | ✅ 402 `no_minutes` when the provider pool is empty; pool hitting 0 mid-job ends it with `state: done` (not `error`) | Platform-wide dispatch pause; detect "short done" |
| F10 | ✅ `POST .../test-call {number, name?}` returns `{}`, with **no call ID** | Match test calls the same way as campaign calls |
| F11 | ✅ Stop: `POST .../dispatch/stop`; in-progress calls continue | Pause/stop flows + window-end stop |
| F12 | ✅ Bulk body takes **numbers only**: no per-contact variables (only `name` on test-call) | ⚠️ Campaign calls can't be personalised per contact in MVP (see §4.9) |
| F13 | ❓ Provider auto-retry of no-answer/busy ("retry later" in diagram) | Allow multiple calls per recipient; bill each answered call; no own auto-retry in MVP |
| F14 | ❓ Rate limits, max numbers per request, error codes for non-live agent / bad numbers | Conservative chunk size (25, configurable); generic error handling |

---

# STAGE 4 — AGENTS & PROVIDER ADAPTER

## 4.1 Agent lifecycle (customer view vs staff view)

```mermaid
stateDiagram-v2
  [*] --> draft: customer creates
  draft --> submitted: customer submits
  submitted --> in_setup: staff picks task
  in_setup --> changes_requested: staff needs info / script rejected
  changes_requested --> submitted: customer edits & resubmits
  in_setup --> live: staff links HumanAwaaz agent + test call OK
  live --> update_pending: customer submits edited version
  update_pending --> live: staff applies update in Studio (old version kept calling meanwhile)
  live --> paused: customer pauses / provider state paused
  paused --> live: resume (only if provider state live)
  live --> archived
  paused --> archived
```

What the customer sees: **Draft · Setting up · Needs your input · Live · Update in progress · Paused · Archived**. HumanAwaaz is never mentioned.

## 4.2 Agent Builder: configuration schema (`agent_versions.config`, zod `AgentConfigV1`)

| Section | Field | Type / limits | Notes |
|---|---|---|---|
| Basics | `display_name` | 2–60 chars | What the customer calls the agent |
| | `use_case` | enum: `lead_qualification`, `appointment_reminder`, `payment_reminder`, `feedback_survey`, `customer_support`, `event_invite`, `custom` | Prefills templates |
| | `language` | `english` \| `hindi` \| `hinglish` | ✅ matches provider enum |
| | `voice_gender` | `female` \| `male` | ✅ matches provider enum |
| | `agent_persona_name` | ≤ 40 chars, optional | e.g. "Priya from ABC Motors" |
| Business | `company_name`, `company_description`, `products_services` | ≤ 2,000 chars each | Context for the agent |
| Opening | `greeting` | ≤ 300 chars | First sentence spoken |
| | `ai_disclosure` | ≤ 200 chars, **required, non-empty** | Prefilled: "This is an automated AI assistant calling on behalf of {company}." ⚖️ |
| Conversation | `instructions` | ≤ 8,000 chars | Script / how to behave |
| | `goals` | 1–5 items, ≤ 200 chars each | What a successful call achieves |
| | `questions_to_ask` | ≤ 15 items `{question, field_key, type: text\|number\|yes_no\|date\|choice, choices?}` | Information to capture |
| | `faqs` | ≤ 30 items `{q, a}` | Knowledge |
| | `objection_handling` | ≤ 20 items `{objection, response}` | |
| | `do_not_say` | ≤ 20 items | Forbidden topics or claims |
| Closing | `closing_line` | ≤ 300 chars | |
| | `opt_out_line` | ≤ 200 chars, required | How the agent handles "don't call me again" |
| Meta | `notes_for_setup_team` | ≤ 1,000 chars | Private to the customer and staff |

Every config is stored with `config_schema_version`, so the schema can evolve without breaking old versions. Validation runs on both web and API (shared zod).

**Templates:** each `use_case` loads a prefilled example (greeting, goals, questions, FAQs) that the customer edits. Templates live in the DB table `agent_templates`, editable from `/admin`.

## 4.3 Tables (schema `app`)

### `agents`
| Column | Type | Notes |
|---|---|---|
| id | uuid | PK; public ID format `agt_…` (base62 of uuid) in API |
| org_id | uuid | FK |
| display_name | text | denormalised from the live/pending version |
| status | text | `draft \| submitted \| in_setup \| changes_requested \| live \| update_pending \| paused \| archived` |
| live_version_id | uuid | nullable FK → agent_versions |
| pending_version_id | uuid | nullable FK → agent_versions |
| provider_agent_id | uuid | nullable FK → provider_agents (set when linked) |
| paused_by_customer | boolean | default false |
| created_by | uuid | |
| archived_at | timestamptz | |

Plan limit: count of non-archived agents ≤ `plan_features.max_agents` (checked on create).

### `agent_versions` (immutable once submitted)
| Column | Type | Notes |
|---|---|---|
| id | uuid | PK |
| agent_id, org_id | uuid | FK |
| version_no | int | unique(agent_id, version_no) |
| config | jsonb | AgentConfigV1 |
| config_schema_version | int | |
| status | text | `draft \| submitted \| in_setup \| changes_requested \| live \| superseded \| rejected` |
| submitted_by, submitted_at | | |
| staff_note | text | shown to customer on `changes_requested` |
| applied_by, applied_at | | staff who made it live |

Drafts are editable. A submitted version is frozen, and edits create a new version.

### `provider_accounts` (platform)
`id, provider_code ('humanawaaz'), label, credential_env_var ('HUMANAWAAZ_API_KEY'), cost_per_minute_paise (250), pool_floor_minutes (e.g. 500), is_default, status`.

### `provider_agents`
| Column | Type | Notes |
|---|---|---|
| id | uuid | PK |
| provider_account_id | uuid | FK |
| external_agent_id | text | HumanAwaaz `agent_id`; **unique(provider_account_id, external_agent_id)** |
| org_id | uuid | owning org |
| agent_id | uuid | FK → agents; **unique where unlinked_at is null** (one live link per agent) |
| name, state, language, gender, phone_number | text | last synced values |
| last_synced_at | timestamptz | |
| linked_by, linked_at, unlinked_at | | |

**Rule:** one HumanAwaaz agent belongs to exactly one of our agents, and therefore one org, forever. Unlinked IDs cannot be re-linked to a different org without a super-admin override, because their call history belongs to the original org.

### `agent_setup_tasks`
| Column | Type | Notes |
|---|---|---|
| id | uuid | PK |
| agent_version_id, agent_id, org_id | uuid | |
| kind | text | `new_agent \| update` |
| status | text | `open \| in_progress \| waiting_customer \| done \| cancelled` |
| assignee | uuid | staff |
| due_at | timestamptz | submitted_at + SLA (platform setting, e.g. 24 h) |
| checklist | jsonb | `{studio_created, language_voice_match, disclosure_included, opt_out_included, script_reviewed, staff_test_call_ok}` |
| internal_notes | text | staff only |

### `agent_templates`
`id, use_case, language, name, config jsonb, is_active, sort_order`.

### `test_calls`
| Column | Type | Notes |
|---|---|---|
| id | uuid | PK |
| org_id, agent_id, provider_agent_id | uuid | |
| to_number | text | E.164 |
| recipient_name | text | passed as `name` (✅ supported on test-call) |
| hold_id | uuid | minute hold |
| requested_by | uuid | |
| is_staff_test | boolean | staff tests during setup are **not charged** to the customer (`hold` skipped, call flagged `internal`) |
| status | text | `requested \| sent \| matched \| no_result \| failed` |
| sent_at | timestamptz | |
| call_id | uuid | nullable, set when matched |

### `platform_flags` (single row)
`dispatch_paused boolean, dispatch_paused_reason text, dispatch_paused_at, maintenance_banner text`.

### `provider_pool_entries`
`id, provider_account_id, balance_minutes int, recorded_by, recorded_at, note`. Staff enter the HumanAwaaz balance from Studio; the estimated pool = last entry − billed minutes since that entry.

### `provider_api_log` (30-day retention)
`id bigint, provider_account_id, method, path_template ('/rasen/agents/:id/calls'), status_code, duration_ms, error_code, numbers_count, ref_type, ref_id, created_at`. **No phone numbers or transcripts stored here.** It's used for debugging and disputes.

## 4.4 Admin setup workflow

```mermaid
sequenceDiagram
  actor C as Customer
  participant APP as /app/agents
  participant API
  actor S as Staff (/admin/agent-setup)
  participant HA as HumanAwaaz Studio + API
  C->>APP: build agent → Submit
  APP->>API: POST /agents/:id/submit
  API->>API: freeze version, status=submitted, create setup task (due in 24h), email staff
  S->>API: claim task (in_progress)
  S->>S: read config (copy-friendly view, per-field copy buttons)
  S->>HA: create agent in Studio (manual), publish → live
  S->>API: POST /admin/agent-setup/:task/link {external_agent_id}
  API->>HA: GET /rasen/agents/{id}  (exists? not linked elsewhere? language/gender match?)
  API-->>S: linked ✓ (warnings if mismatch)
  S->>API: staff test call to staff number (free)
  S->>API: complete task (checklist all ✓)
  API->>API: version → live, agent → live, email customer "Your agent is live"
```

- **Changes requested:** staff write a note, and the customer sees it with the version reopened as a new draft copy.
- **Update flow:** the customer edits a live agent and submits a new version, which becomes an `update` task. Staff see a **field-by-field diff** (old vs new) and apply it in Studio. **The same HumanAwaaz agent ID is kept.** On completion, the new version becomes live and the old one `superseded`. During the update the old configuration keeps calling (it's what's in Studio until staff save).
- **Script review:** staff must reject scripts that impersonate another business, lack disclosure or opt-out handling, make misleading claims, or target prohibited purposes. Reasons are stored, and the audit log is written.
- **SLA:** overdue tasks are highlighted in `/admin` and emailed to staff.

## 4.5 Provider adapter

### Package layout
```
packages/providers/
  core/          types.ts (NormalizedAgent, NormalizedCall, DispatchSnapshot), errors.ts, capabilities.ts, billing.ts
  humanawaaz/    client.ts (HTTP), adapter.ts (implements VoiceProvider), mapper.ts, billing.ts, fixtures/
  fake/          fake-server.ts (same 8 endpoints, scenario-driven) — CI + staging sandbox
```

### Interface `VoiceProvider`
| Method | HumanAwaaz mapping |
|---|---|
| `capabilities()` | `{ bulkDispatch: true, singleCall: true, perCallVariables: false, singleCallName: true, webhooks: false, transcripts: true, summaries: true, recordings: false, agentManagement: false, balanceQuery: false, oneJobPerAgent: true }` |
| `listAgents()` | `GET /rasen/agents` |
| `getAgent(extId)` | `GET /rasen/agents/{id}` |
| `startDispatch(extId, numbers[])` | `POST /rasen/agents/{id}/calls` → `DispatchSnapshot` |
| `getDispatch(extId)` | `GET /rasen/agents/{id}/dispatch` → snapshot \| null |
| `stopDispatch(extId)` | `POST /rasen/agents/{id}/dispatch/stop` |
| `placeTestCall(extId, number, name?)` | `POST /rasen/agents/{id}/test-call` |
| `listCalls(extId, {days, toNumber?, cursor?})` | `GET /rasen/agents/{id}/calls` → `{calls, nextCursor}` |
| `getCall(extCallId)` | `GET /rasen/calls/{id}` |
| `billableMinutes(call)` | `status === 'answered' && duration_seconds > 0 ? ceil(duration_seconds/60) : 0` |

### HTTP client rules
| Concern | Rule |
|---|---|
| Base URL | `https://voiceapi.humanawaaz.com` (env-overridable to point at the fake server) |
| Auth | `Authorization: Bearer ${HUMANAWAAZ_API_KEY}`; **worker only** |
| Timeouts | connect 5 s; GET total 20 s; POST total 30 s |
| Retries | **GET only**: 3 attempts, exponential backoff with jitter (0.5 s, 1.5 s, 4 s) on network errors, 429, 5xx. **POSTs are never auto-retried.** Callers use the reconciliation logic in §5.6. |
| Concurrency | Global semaphore: max 4 in-flight requests to the provider |
| Circuit breaker | Opens after 5 failures (network/5xx) within 2 min; half-open after 60 s with one probe. Open = lanes wait, banner in admin. |
| Logging | One `provider_api_log` row per request + pino line (no numbers, no transcripts) |

### Error mapping (provider → our internal codes; customers see only generic messages)
| Provider response | Internal code | Effect |
|---|---|---|
| 401 | `provider_auth_failed` | **Critical alert**; global dispatch pause (key revoked/rotated?) |
| 402 `no_minutes` | `provider_pool_empty` | Global dispatch pause + urgent alert; customer sees "Calling is temporarily unavailable" |
| 404 on agent | `provider_agent_missing` | Agent → paused, staff alert (deleted in Studio?) |
| 404 on call | `provider_call_missing` | Retry later; after 24 h mark `review` |
| 400/422 | `provider_rejected` | Chunk fails; recipients back to pending once; staff alert with the error code (no details documented ❓) |
| 429 | `provider_rate_limited` | Honour `Retry-After` if present, else 30 s backoff |
| 5xx / timeout | `provider_unavailable` | Retry (GET) / reconcile (POST); counts toward the breaker |
| Unknown `status` string | — | Stored raw, normalised to `failed`, flagged for review (not billed) |

## 4.6 Agent sync job
- `agents.sync` every **5 min** (pg-boss cron) plus on demand (admin button, before campaign start). It calls `listAgents()` once and updates every linked `provider_agents` row.
- State effects:
  - Provider `live`: our agent becomes `live`, unless the customer paused it.
  - Provider `paused` / `draft`: our agent shows **paused (by platform)**. Running campaigns become `blocked: agent_not_live`, and the lane stops dispatching new chunks (no stop call, since the provider already isn't calling).
  - Linked ID missing from the list: `provider_agent_missing` alert.
  - **Unlinked agents in the account** (created in Studio but not linked) are listed in admin as "unassigned", so nothing is forgotten.

## 4.7 Test calls
| Rule | Value |
|---|---|
| Who | org `manager`+ (customer), or staff (free) |
| Preconditions | agent `live` (provider state verified live in the last 5 min, or synced on demand); **no dispatch job running on that agent** (❓ unknown whether test-call and dispatch can overlap, so we don't risk it); number passes suppression; inside calling window |
| Limits | 10 test calls per org per day, 1 at a time per agent, same number at most 3/day |
| Minutes | `reserve_minutes(org, 5, 'test_call')` before sending; settled on match; remainder released |
| Matching | after send, poll `listCalls(extId, {days:1, toNumber})` every 10 s for up to 10 min; the first call with `created_at ≥ sent_at − 60 s` is matched (§5.6 rules) |
| No result in 10 min | `no_result`; hold released; late arrival is still ingested and settled by the normal poller (§5.6 orphan rules) |

## 4.8 Stage 4 API

**Customer (`/internal/orgs/:orgId`):**
| Method & path | Role | Purpose |
|---|---|---|
| GET `/agent-templates` | viewer | templates by use case and language |
| GET `/agents` · GET `/agents/:id` | viewer | list / detail (status, live config, pending version, phone number, last sync) |
| POST `/agents` | manager | create draft (plan limit check) |
| PATCH `/agents/:id/draft` | manager | edit the current draft version |
| POST `/agents/:id/submit` | manager | freeze & submit (new or update) |
| POST `/agents/:id/withdraw` | manager | withdraw a submitted (not yet in_setup) version |
| POST `/agents/:id/pause` · `/resume` | manager | customer pause (blocks campaigns; no provider call needed) |
| POST `/agents/:id/archive` | admin | not allowed while campaigns are running |
| GET `/agents/:id/versions` | manager | history with diff |
| POST `/agents/:id/test-calls` | manager | `{to_number, recipient_name?}` |
| GET `/agents/:id/test-calls` | manager | recent test calls + results |

**Admin (`/internal/admin`):**
| Method & path | Staff role | Purpose |
|---|---|---|
| GET `/agent-setup?status&assignee&overdue` | admin, support | task queue |
| POST `/agent-setup/:taskId/claim` | admin, support | assign to self |
| POST `/agent-setup/:taskId/request-changes` | admin, support | note to customer |
| POST `/agent-setup/:taskId/link` | admin | `{external_agent_id}`; validates via provider |
| PATCH `/agent-setup/:taskId/checklist` | admin, support | tick items |
| POST `/agent-setup/:taskId/complete` | admin | requires link + all checklist items |
| POST `/agent-setup/:taskId/reject` | admin | reason required |
| GET `/provider-agents` | any | all HumanAwaaz agents incl. unassigned |
| POST `/provider-agents/sync` | admin | on-demand sync |
| POST `/provider-agents/:id/unlink` | super_admin | reason required |
| POST `/agents/:id/test-calls` | admin, support | free staff test call |
| GET · POST · PATCH `/agent-templates` | admin | manage templates |

## 4.9 Known product limitation: personalisation (F12)
HumanAwaaz's bulk API accepts **only phone numbers**. Customer contact fields (name, amount due, appointment time) **cannot be passed per call** through the documented API. The provider's Studio has per-recipient data, but there is no API for it (the `/sync` endpoint appears only in their frontend guide ❓).

**MVP behaviour:**
- The UI tells the customer: "Calls use your agent's script; personal details per contact are not yet supported."
- Contact attributes are still stored (Stage 5) so the feature can light up later.
- The adapter flag `perCallVariables: false` hides the column-to-variable mapping.

**Top-priority question to HumanAwaaz:** a supported way to pass per-number variables (e.g. `numbers: [{number, variables}]` or a recipients API).

## Stage 4 acceptance
- [ ] Customer can create, save draft, submit, see status changes, respond to "changes requested", and see "Live" with the agent's caller number.
- [ ] Staff queue shows the task with an SLA timer. Linking rejects unknown IDs and IDs linked to another org, and warns on language/gender mismatch.
- [ ] An update keeps the same HumanAwaaz agent, and the old version remains live until staff complete the update.
- [ ] Agent sync reflects a Studio pause within 5 min and blocks campaigns and test calls.
- [ ] Customer test call: rings, matched to the call record, minutes settled correctly; staff test calls cost the customer nothing.
- [ ] No API response, email, error or page contains "HumanAwaaz", provider IDs or provider URLs (automated check: grep API responses in E2E tests for a denylist).
- [ ] Adapter contract tests pass against recorded fixtures and the fake server; error mapping covers 401/402/404/429/5xx/timeouts.

---

# STAGE 5 — CALLING ENGINE

## 5.1 Contacts

### Tables
**`contacts`**
| Column | Type | Notes |
|---|---|---|
| id | uuid | PK |
| org_id | uuid | FK |
| phone_e164 | text | CHECK `^\+[1-9]\d{6,14}$`; **unique(org_id, phone_e164) where deleted_at is null** |
| name | text | ≤ 120 |
| email | citext | optional |
| attributes | jsonb | free-form columns from imports (≤ 30 keys, ≤ 8 KB) |
| tags | text[] | |
| consent_status | text | `unknown \| obtained \| withdrawn` |
| consent_source, consent_at | text, timestamptz | e.g. "web form", "existing customer" |
| opted_out_at | timestamptz | set → contact is suppressed for this org |
| last_call_status, last_called_at, call_count | | maintained by settlement |
| deleted_at | timestamptz | soft delete; hard purge job after 30 days (DPDP erasure) |

**`contact_lists`** (`id, org_id, name, description, contact_count`), **`contact_list_members`** (`list_id, contact_id, org_id, added_at`, PK(list_id, contact_id)).

**`contact_imports`**
`id, org_id, list_id, file_path, file_name, file_size, status (uploaded|mapping|processing|completed|failed), column_mapping jsonb, options jsonb {default_country:'91', update_existing:bool}, total_rows, imported, updated, invalid, duplicate_in_file, suppressed, report_path, error, created_by, started_at, finished_at`.

**`suppression_entries`**
`id, org_id (null = platform-wide), phone_e164, reason (opt_out|complaint|dnd_request|invalid|manual|legal), source (customer|staff|call|import|api), note, created_by, created_at`. Unique index on `(coalesce(org_id, '00000000-…'), phone_e164)`.

### Import pipeline
1. The browser gets a **signed upload URL** for the private Storage bucket `imports/{org}/{import_id}` (CSV or XLSX, ≤ 20 MB, ≤ 100k rows per plan limit).
2. The API reads the header row and returns detected columns. The customer maps them: *phone* (required), *name*, others go to attributes.
3. Job `contacts.import` (worker) **streams** the file:
   1. Trim and strip spaces, dashes, brackets and dots.
   2. Parse with `libphonenumber-js` using default country IN: a 10-digit number gets `+91` (✅ the provider's guidance is to add +91 server-side).
   3. **Allowed destinations: India (+91) mobile and landline only at launch** (platform setting `allowed_country_codes`). Others are invalid with reason `country_not_allowed`.
   4. De-duplicate within the file, then upsert into `contacts` in batches of 1,000.
   5. Mark suppressed numbers (still imported, but flagged in the report).
4. The worker writes a **result report CSV** (row, phone, status, reason) to Storage, updates totals and notifies the uploader.
5. Imports are idempotent per `import_id`. A failed job can resume from the last committed batch (`processed_rows` checkpoint).

## 5.2 Compliance gates (enforced by the engine, not just the UI)

| Gate | Where enforced | Rule |
|---|---|---|
| Suppression | campaign build + **again at chunk build** | Skip if in org suppression, platform suppression, or contact `opted_out_at` set |
| Consent | campaign create | Customer must declare purpose and confirm consent (checkbox text is versioned; acceptance stored with user, time, IP) |
| Purpose | campaign create | `service` \| `transactional` \| `promotional`. ⚖️ Promotional is **disabled by default** per platform setting until legal advice on DLT/140-series is in. Staff can enable per org after verifying DLT details. |
| Calling window | chunk build + window-end stop | Org window (default 10:00–19:00 IST ⚖️) **intersected with platform hard window**; days of week; no chunk starts within 15 min of window end |
| Frequency cap | chunk build | Same number not called by the same org more than **N times in 24 h** (platform default 2, counting answered + attempted) and never in two running campaigns at once |
| Opt-out capture | after call | Staff and customers can mark "opted out" from call details. 💡 Later: auto-flag summaries containing opt-out intent for review. |

## 5.3 Campaign model

### `campaigns`
| Column | Type | Notes |
|---|---|---|
| id | uuid | PK (`cmp_…` public) |
| org_id, agent_id | uuid | agent must belong to the org |
| provider_agent_id | uuid | snapshot of the link at start |
| name | text | |
| status | text | `draft \| scheduled \| running \| paused \| completing \| completed \| stopped \| failed` |
| blocked_reason | text | null or `outside_window \| agent_busy \| agent_not_live \| insufficient_minutes \| platform_paused \| provider_unavailable \| org_suspended` (running but waiting) |
| purpose | text | see 5.2 |
| compliance_ack | jsonb | `{text_version, accepted_by, accepted_at, ip}` |
| source_list_ids | uuid[] | |
| schedule_start_at | timestamptz | null = start now |
| window_start, window_end | time | default from org settings |
| days_of_week | smallint[] | default Mon–Sat `{1..6}` |
| est_minutes_per_call | int | default 2 (hold sizing), 1–10 |
| counts | jsonb | `{total, pending, queued, dispatched, answered, no_answer, busy, failed, no_result, skipped, canceled}` (cache, updated by worker) |
| minutes_used | int | Σ billed |
| created_by, started_at, completed_at | | |
| stopped_by, stop_reason | | |

### `campaign_recipients`
| Column | Type | Notes |
|---|---|---|
| id | uuid | PK |
| org_id, campaign_id, contact_id | uuid | |
| phone_e164 | text | **unique(campaign_id, phone_e164)** |
| status | text | `pending \| skipped \| queued \| dispatched \| answered \| no_answer \| busy \| failed \| no_result \| canceled` |
| skip_reason | text | `suppressed \| invalid \| frequency_cap \| duplicate_running` |
| chunk_id | uuid | current/last chunk |
| attempts | smallint | our dispatch attempts (not provider retries) |
| best_call_id | uuid | the call that defines the final status |
| updated_at | timestamptz | |

Indexes: `(campaign_id, status)`, `(org_id, phone_e164)`.

### Campaign state machine
```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> scheduled: launch (future start)
  draft --> running: launch (now)
  scheduled --> running: start time reached
  running --> paused: customer pause
  paused --> running: resume
  running --> completing: no pending recipients left
  completing --> completed: last chunk closed
  running --> stopped: customer stop / staff stop
  paused --> stopped
  running --> failed: unrecoverable (agent deleted, org closed)
  note right of running: blocked_reason may be set\n(window, agent busy, minutes, platform pause)\nwhile status stays running
```

**Launch checks (API, `POST /campaigns/:id/launch`):**
1. Agent is `live`.
2. Org is active.
3. Recipients built: suppression, invalid and frequency-cap rows get `skipped`.
4. ≥ 1 pending recipient.
5. **Wallet has at least one chunk's hold** (`chunk_size × est_minutes_per_call`); otherwise `insufficient_minutes`.
6. Compliance acknowledgement present.
7. Plan limit `max_concurrent_campaigns`.

**Estimate shown before launch:**
- worst case = `pending × est_minutes_per_call` minutes
- typical = `pending × historical answer rate (org, default 40%) × avg billed minutes (org, default 2)`

The estimate is shown as minutes and ₹ value at ₹5/min. It is informational only; holds are taken per chunk.

## 5.4 Dispatch engine: agent lanes

An **agent lane** is the single execution slot per HumanAwaaz agent (F3). All campaigns of an org that use the same agent share its lane, ordered by `started_at`.

### `agent_lanes`
| Column | Type | Notes |
|---|---|---|
| provider_agent_id | uuid | PK |
| org_id | uuid | |
| state | text | `idle \| sending \| active \| closing \| cooldown` |
| active_chunk_id | uuid | nullable |
| next_action_at | timestamptz | when the loop should next touch this lane |
| last_poll_at | timestamptz | |
| consecutive_errors | int | |

### `dispatch_chunks`
| Column | Type | Notes |
|---|---|---|
| id | uuid | PK |
| org_id, campaign_id, provider_agent_id | uuid | |
| seq | int | unique(campaign_id, seq) |
| status | text | `prepared \| sending \| sent \| provider_finished \| closed \| send_failed \| rejected_busy \| canceled` |
| numbers_count | int | |
| hold_id | uuid | ledger hold |
| idempotency_key | text | unique (`chunk:{id}`) |
| send_attempts | smallint | |
| sent_at | timestamptz | moment we called POST (used for matching) |
| provider_state, provider_total, provider_dispatched, provider_failed | | last snapshot |
| provider_started_at, provider_finished_at | timestamptz | |
| short_done | boolean | job `done` but `dispatched + failed < total` (likely provider pool ran out, F9) |
| close_deadline | timestamptz | when grace period ends |
| closed_at | timestamptz | |

### Lane loop (worker)
For the 10-second cadence, a lightweight in-process loop runs every **5 s**. It is guarded by a Postgres **advisory lock** (single leader even if two workers ever run), and processes lanes where `next_action_at ≤ now()`. The work for each lane runs under `pg_try_advisory_xact_lock(hash(provider_agent_id))`, so a lane is never processed twice at once.

```mermaid
flowchart TD
  A[Lane due] --> B{active chunk?}
  B -- no --> C{platform paused? breaker open? org suspended?}
  C -- yes --> W[set campaign blocked_reason, next_action_at +60s]
  C -- no --> D[pick oldest running campaign on this lane with pending recipients]
  D -- none --> I[lane idle]
  D --> E{agent live? inside window? frequency OK?}
  E -- no --> W
  E -- yes --> F[BUILD CHUNK — one DB transaction]
  F --> G{reserve_minutes OK?}
  G -- no --> H[rollback · campaign blocked insufficient_minutes · notify org]
  G -- yes --> S[SEND CHUNK]
  B -- yes --> P[POLL CHUNK]
```

### Build chunk (one transaction)
1. Select up to `chunk_size` (platform setting, default **25**) `pending` recipients of the campaign `FOR UPDATE SKIP LOCKED`, ordered by id.
2. Re-check suppression and frequency caps; failures become `skipped`.
3. Create `dispatch_chunks` (`prepared`), set recipients to `queued` with `chunk_id`.
4. `reserve_minutes(org, numbers_count × est_minutes_per_call, 'campaign_chunk', chunk_id, 'hold:chunk:'||id)`.
5. Commit, then set lane `sending`.

### Send chunk (outside transaction)
1. `getDispatch(extId)` first. If a job is **already running** (e.g. started from Studio, or a previous attempt), **don't send**. Lane goes to `cooldown` 30 s, chunk stays `prepared`. *(Prevents F3 "returns existing job" confusion.)*
2. Set `chunk.sent_at = now()`, `send_attempts += 1`, status `sending`.
3. `startDispatch(extId, numbers)`.
4. **Acceptance check:** the response is accepted only if `state = running` **and** `total = numbers_count` **and** `started_at ≥ sent_at − 5 s` (clock-skew tolerance). Otherwise the provider returned someone else's job: chunk `rejected_busy`, recipients back to `queued`, retry after cooldown.
5. Accepted: chunk `sent`, recipients `dispatched`, lane `active`, `next_action_at = now + 10 s`.

**Failure handling for the POST:**
| Outcome | Action |
|---|---|
| 402 `no_minutes` | Set `platform_flags.dispatch_paused` (reason `provider_pool_empty`), urgent alert, release the chunk hold, recipients back to `pending`, chunk `canceled` |
| 401 | Same as above with reason `provider_auth_failed` |
| 4xx other | Chunk `send_failed`, release hold, recipients back to `pending` (attempts +1; after 2 failed attempts a recipient becomes `failed` with reason), staff alert |
| Timeout / 5xx / network | **Never resend blindly.** After 15 s, `getDispatch(extId)`: if a running job matches the acceptance check, treat as **accepted**. If no job, retry the send (max 3 attempts, backoff 30 s / 2 min / 5 min). If inconclusive, wait and recheck (the job may appear late). After 3 attempts: `send_failed` as above. |

### Poll chunk (every 10 s while `active`)
1. `getDispatch(extId)` updates the snapshot (`dispatched`, `failed`, `state`).
2. **Ingest calls** (§5.6) for this agent since `sent_at − 60 s`.
3. If `state ∈ {done, stopped, error}`: chunk `provider_finished`. Compute `short_done` (done and `dispatched + failed < total`). Set `close_deadline = now + 3 min` (normal) or **+15 min** (short_done / error / stopped), to catch late call records.
4. **Close** when every recipient of the chunk has a matched call, **or** `close_deadline` has passed:
   - Unmatched recipients:
     - normal `done`: become `no_result` (no charge, flagged).
     - `stopped` by us (pause/window end): go back to `pending` (attempts unchanged), but only after a targeted `listCalls(toNumber)` check per number confirms no call exists. This prevents re-dialing someone who was actually called.
     - `short_done`: same check, then back to `pending`. Platform dispatch is paused (pool likely empty) and staff are alerted.
     - `error`: same check, then back to `pending`, attempts +1.
   - `release_hold(chunk.hold_id)` returns any unused minutes.
   - Chunk `closed`, lane `idle` (next chunk on the next tick).

## 5.5 Pause, stop, window end, auto-stop

| Trigger | Action |
|---|---|
| Customer **pause** | Campaign `paused`. If its chunk is active: `stopDispatch(extId)` (in-progress calls finish, F11). Chunk closes per §5.4 (undialed numbers back to `pending`). Resume picks up from there. |
| Customer **stop** | Same, then all `pending`/`queued` recipients become `canceled`; campaign `stopped` after the chunk closes. |
| **Window end** | Lane loop checks `now ≥ window_end` while a chunk is active: `stopDispatch`, campaign stays `running` with `blocked_reason = outside_window`, and resumes next window. |
| **Low balance auto-stop** | After each settlement: if the chunk hold is used up **and** `wallet.available_minutes ≤ 0`, then `stopDispatch`, campaign `blocked: insufficient_minutes`, email org owners. Resumes automatically once the wallet allows the next chunk hold. |
| **Agent not live** (sync) | Lane stops building chunks. The active provider job stops on its own because the agent isn't live. Campaign `blocked: agent_not_live`. |
| **Platform pause** (402/401/pool floor/staff switch) | No new chunks anywhere; active chunks finish naturally; admin banner + alerts. Staff resume via `/admin/system`. |
| **Platform pool guard** | Every 5 min: `estimated_pool = last_entry − billed_since`. If `< pool_floor_minutes`, platform pause with reason `pool_low` + urgent alert. Also alerts when `estimated_pool < customer_unused_minutes × 1.2` (liability) without pausing. |
| **Staff stop** | Admin can pause/stop any campaign (reason required, audited). |

## 5.6 Call ingestion & matching

### `calls`
| Column | Type | Notes |
|---|---|---|
| id | uuid | PK (`call_…` public) |
| org_id | uuid | from the provider agent's owner |
| provider_account_id, provider_agent_id, agent_id | uuid | |
| provider_call_id | text | **unique(provider_account_id, provider_call_id)** |
| origin | text | `campaign \| test \| staff_test \| orphan` |
| campaign_id, recipient_id, chunk_id, test_call_id | uuid | nullable |
| to_number | text | |
| status | text | `answered \| no_answer \| busy \| failed` (normalised) |
| provider_status_raw | text | |
| duration_seconds | int | |
| billed_minutes | int | `ceil(duration/60)` if answered, else 0 |
| billing_state | text | `pending \| settled \| not_billable \| review \| internal` |
| provider_created_at | timestamptz | |
| summary | text | |
| transcript | text | purged after org retention days (set null, `transcript_purged_at`) |
| transcript_state | text | `pending \| available \| unavailable \| purged` |
| transcript_attempts | smallint | |
| ingested_at, updated_at | timestamptz | |

Indexes: `(org_id, provider_created_at desc)`, `(campaign_id, provider_created_at)`, `(provider_agent_id, to_number, provider_created_at)`, `(billing_state) where billing_state in ('pending','review')`, `(transcript_state) where transcript_state='pending'`.

**`call_events`**: `id, call_id, org_id, type (ingested|status_changed|matched|settled|transcript_ready|flagged|opt_out_marked), data jsonb, created_at`.

### Ingestion algorithm (per agent)
1. `listCalls(extId, {days: 1})`, newest first. Walk pages with `cursor` **until a call's `created_at` < cutoff** (cutoff = oldest open chunk's `sent_at − 60 s`, or last sync − 5 min).
2. For each call: **upsert by `provider_call_id`**. New rows insert; existing rows update only changed fields (status/duration/transcript/summary), and changes write `call_events`.
3. **Match** each unmatched call (in order):
   1. **Campaign:** an open or recently closed (≤ 48 h) chunk on this agent with a recipient whose `phone_e164 = to_number` and `chunk.sent_at − 60 s ≤ created_at`. Pick the most recent such chunk. Uniqueness is guaranteed because one lane means one chunk at a time per agent, a number appears once per campaign, and the frequency rule prevents the same number in two running campaigns.
   2. **Test call:** a `test_calls` row with the same agent + number, `sent_at − 60 s ≤ created_at ≤ sent_at + 15 min`.
   3. Otherwise **`orphan`**: e.g. a call started from Studio by staff, or a late provider retry outside 48 h. Owned by the agent's org, `billing_state = review` (**not auto-charged**), shown in admin for a decision (charge or mark internal).
4. **Recipient status:** the best outcome wins (`answered > busy > no_answer > failed`). `best_call_id` is updated. Multiple calls per recipient are allowed (F13 provider retries); each is a separate row.
5. **Settle** (§5.7) if the call is terminal with a known duration.

### Late data
- **Transcript sweep** (`calls.transcripts` job, every 1 min): `answered` calls with `transcript_state = pending` are re-fetched with `getCall` at +1, +5, +15, +60 min and +6 h. After 24 h they become `unavailable`.
- **Daily backfill** (`calls.backfill`, nightly): `listCalls(days: 2)` for every linked agent, catching anything missed during outages. It is idempotent thanks to the upsert.

## 5.7 Settlement
Triggered when a call is ingested or updated to a terminal state:

| Call | Action |
|---|---|
| `answered`, `duration_seconds > 0` | `billed = ceil(duration_seconds/60)`; `settle_usage(hold, call_id, billed, cost_per_minute_paise=250, idem='usage:'||call_id)`. The hold is the chunk's hold (campaign) or the test call's hold. If that hold is already closed (late call), settle with no hold: minutes come from available, and may create a deficit. `billing_state = settled`. |
| `answered`, duration null or 0 | `billing_state = review` (❓ undocumented edge case); no charge until staff decide |
| `no_answer` / `busy` / `failed` | `billed = 0`, `billing_state = not_billable` |
| `orphan` | `review` |
| `staff_test` | `internal`; cost recorded on platform books only |
| Duration **changes after settlement** | No automatic re-charge. Flag `review` with old/new values; staff can apply an adjustment. |

After settlement:
- campaign `minutes_used` and `counts` update
- contact `last_call_status`/`last_called_at`/`call_count` update
- low-balance check (§5.5)

## 5.8 Jobs & loops summary

| Job / loop | Mechanism | Cadence | Purpose |
|---|---|---|---|
| Lane loop | in-process loop + advisory locks | every 5 s | build/send/poll/close chunks |
| `campaigns.scheduler` | pg-boss cron | every 1 min | start `scheduled` campaigns; clear `outside_window` blocks; reconcile counts |
| `agents.sync` | pg-boss cron | 5 min | agent state |
| `calls.transcripts` | pg-boss cron | 1 min | late transcripts/summaries |
| `calls.backfill` | pg-boss cron | nightly 02:00 IST | missed calls |
| `contacts.import` | pg-boss job | on upload | streaming import |
| `holds.expire` | pg-boss cron | 10 min | crash safety (Stage 3) |
| `pool.check` | pg-boss cron | 5 min | pool floor + liability alert |
| `wallet.invariants` | pg-boss cron | nightly | I1–I5 |
| `retention.purge` | pg-boss cron | nightly | transcripts past retention, soft-deleted contacts > 30 days |
| `exports.calls` | pg-boss job | on request | CSV export to Storage + signed link |
| Worker heartbeat | in-process | 30 s | health |

**Provider request budget (rough):** each active lane makes about 2 requests every 10 s (dispatch + 1–2 pages of calls). 10 busy agents ≈ 2–3 req/s. That is well within normal API limits, but ❓ confirm the provider's actual rate limit.

## 5.9 Stage 5 API

**Customer (`/internal/orgs/:orgId`):**
| Method & path | Role | Purpose |
|---|---|---|
| GET · POST · PATCH · DELETE `/contacts` (+ `/contacts/:id`) | viewer / manager | CRUD, search by phone/name/tag, cursor |
| POST `/contacts/:id/opt-out` | member | suppress + note |
| GET · POST · PATCH · DELETE `/lists` (+ members add/remove) | manager | lists |
| POST `/imports` → upload URL · POST `/imports/:id/mapping` · GET `/imports/:id` | manager | import flow + report link |
| GET · POST · DELETE `/suppression` | manager | org suppression list (bulk add via CSV) |
| GET · POST `/campaigns` · GET · PATCH `/campaigns/:id` | viewer / manager | draft editing |
| POST `/campaigns/:id/estimate` | manager | recipient counts after filters + minutes/₹ estimate |
| POST `/campaigns/:id/launch` | manager | with compliance ack; `Idempotency-Key` |
| POST `/campaigns/:id/pause` · `/resume` · `/stop` | manager | |
| GET `/campaigns/:id/progress` | viewer | counts, minutes used, lane/blocked state, current chunk progress |
| GET `/campaigns/:id/recipients?status` | manager | per-number outcomes, CSV |
| GET `/calls?campaign&agent&status&from&to&q&cursor` | member | history |
| GET `/calls/:id` | member | detail incl. summary, transcript (role-gated), events |
| POST `/calls/:id/mark-opt-out` | member | suppress the number |
| POST `/exports/calls` · GET `/exports/:id` | manager | async export |

**Admin (`/internal/admin`):**
| Method & path | Staff role | Purpose |
|---|---|---|
| GET `/campaigns?status&org` · POST `/campaigns/:id/pause\|stop` | any / admin | platform-wide control (reason required) |
| GET `/calls?…` · GET `/calls/:id` | any (transcript view audited) | |
| GET `/billing/review` · POST `/calls/:id/resolve` `{action: charge\|internal\|no_charge, minutes?}` | finance, super_admin | orphan / review calls |
| GET `/system` | any | lanes, active chunks, breaker, platform flags, queue depth, last sync times |
| POST `/system/dispatch-pause` · `/dispatch-resume` | admin+ | global switch (reason required) |
| GET · POST `/provider-pool` | finance, admin+ | balance entries, estimate, liability |
| GET · POST · DELETE `/suppression/platform` | admin+ | platform-wide suppression |
| GET · PATCH `/platform-settings/calling` | super_admin | chunk size, hard window, frequency cap, allowed countries, promotional toggle |

## 5.10 Web pages (Stages 4–5)

| Route | Content |
|---|---|
| `/app/agents` | Agent cards: status pill, language, voice, caller number, "Test call" |
| `/app/agents/new`, `/app/agents/[id]/edit` | Agent Builder: template picker, then sectioned form (Basics, Business, Opening, Conversation, Closing), live preview of the "call flow" outline, save draft / submit |
| `/app/agents/[id]` | Overview, status timeline, versions & diff, test calls, setup-team notes |
| `/app/contacts`, `/app/contacts/lists/[id]`, `/app/contacts/import` | Table, lists, 3-step import wizard (upload → map → result report) |
| `/app/suppression` | Opt-out / do-not-call list |
| `/app/campaigns`, `/app/campaigns/new` | Wizard: agent → audience → schedule & window → compliance → estimate → launch |
| `/app/campaigns/[id]` | Live progress (auto-refresh 10 s), blocked-reason banner, pause/resume/stop, recipients table |
| `/app/calls`, `/app/calls/[id]` | History + detail (status timeline, minutes billed, summary, transcript viewer, mark opt-out) |
| `/admin/agent-setup`, `/admin/agent-setup/[taskId]` | Queue with SLA; task view: config with copy buttons, diff for updates, link field, checklist, test call, request changes / complete |
| `/admin/provider-agents` | All provider agents incl. unassigned |
| `/admin/campaigns`, `/admin/calls`, `/admin/billing/review` | Platform-wide views |
| `/admin/system` | Lanes, chunks, breaker, flags, pool, global pause switch |

## 5.11 Fake provider & test plan

**Fake HumanAwaaz server** (`packages/providers/fake`):
- Implements the 8 documented endpoints with the same shapes.
- It is scenario-driven per agent: answer ratio, duration distribution, dial pace, latency, injected 5xx/timeouts, 402 at N minutes, `done`-on-pool-empty, `error` mid-job, "returns existing job" when busy, late call records (+2 min), late transcripts, provider retries of no-answer, unknown status strings.
- Used in CI integration tests and in **staging "sandbox mode"** (an org flag routes its agents to the fake server, so demos cost nothing).

**Required test scenarios (CI, against the fake):**
1. 100-recipient campaign, mixed outcomes: every recipient terminal; Σ billed = Σ ceil(duration/60) of answered calls; wallet invariants hold.
2. Send timeout where the job actually started: no double send; chunk accepted via reconciliation.
3. "Returns existing job": chunk marked `rejected_busy`; no recipient marked dispatched wrongly.
4. 402 on send: platform pause, hold released, recipients pending.
5. Pool empties mid-job (`short_done`): undialed numbers verified then re-queued; nothing double-dialed; staff alerted.
6. Customer pause mid-chunk, then resume: no number called twice; remaining numbers continue.
7. Window end mid-chunk: stop issued; resumes next window.
8. Insufficient minutes mid-campaign: auto-stop; resumes after top-up.
9. Long calls overrun the hold: deficit created; next purchase recovers it.
10. Provider retries a no-answer: second call matched to the same recipient; billed only if answered.
11. Late call after chunk close (≤ 48 h): matched and settled without a hold.
12. Orphan call (Studio-initiated): goes to billing review, not charged.
13. Agent paused in Studio mid-campaign: campaign blocked; resumes when live.
14. Two campaigns, same agent: run sequentially through the lane; never two jobs.
15. Duplicate ingestion of the same call (overlapping polls): one row, one charge.
16. Import 100k rows with 10% invalid and 5% duplicates: correct report; under memory budget (< 200 MB worker RSS).

**Real-provider smoke test (staging, manual, before launch):** 1 agent, 5 staff numbers, 1 campaign. Verify status mapping, duration, billing rounding vs the HumanAwaaz Studio minute meter, transcript arrival time, and whether `test-call` and dispatch can overlap. Record findings back into this document (resolves several ❓).

## Stage 5 acceptance
- [ ] All 16 CI scenarios pass.
- [ ] Real smoke test: our billed minutes equal the HumanAwaaz minute decrease for the same calls.
- [ ] Suppressed, opted-out, invalid and frequency-capped numbers are never sent to the provider (verified by provider_api_log counts vs recipients).
- [ ] A campaign can't launch without minutes for one chunk; no chunk is sent without a successful hold.
- [ ] Pause/stop/window-end never cause a number to be dialed twice by us.
- [ ] Global dispatch pause works from `/admin/system` within one lane-loop tick.
- [ ] Customer pages never show provider names or IDs; staff pages show them.

---

## Updated questions for HumanAwaaz (priority order)
1. **Per-number variables** in bulk calls (or a recipients/`/sync` API): biggest product gap.
2. **Rate limits** and **max numbers per `POST /calls`**.
3. Does the provider **auto-retry** no-answer/busy? How many times, and after how long?
4. Error codes for non-live agent, invalid numbers, unknown agent.
5. Can **test-call** run while a dispatch job is active on the same agent?
6. Can `POST /calls` return a **job ID** and **per-number call IDs**? Can test-call return a `call_id`?
7. Is `duration_seconds` final when `status` first appears, and can an `answered` call have 0/null duration?
8. **Webhooks** roadmap.
9. Balance endpoint (`/rasen/bootstrap` is mentioned in their frontend guide only).
10. Caller ID series and DLT handling (⚖️), plus written white-label/reseller permission.

## Next design iteration
**Stage 6 (customer dashboard) + Stage 7 (admin panel & launch readiness):** screen-by-screen layouts, KPI definitions and SQL for reports, and the launch runbooks (provider outage, pool empty, key rotation, incident response).
