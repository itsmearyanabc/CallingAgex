# Stage 4 — Agents (built in our panel) & voice-provider connection: status

**Date:** 22 Nov 2026 · Design: [DESIGN_STAGES_4-5.md](DESIGN_STAGES_4-5.md) §Stage 4 · Live database: migration `0004_agents` applied (ARMEDIAS tables unchanged).

## What exists

| Area | Built | Verified by |
|---|---|---|
| Agent Builder (customer) | `/app/agents`. The customer starts from 4 templates (lead qualification, appointment reminder, payment reminder, feedback survey, all with company name filled in) or from scratch. A 5-step builder covers basics, business, opening (AI disclosure required), conversation (script, goals, questions, FAQs, objections, never-say) and closing ("don't call me again" handling required). It supports saving a draft, submitting, withdrawing, pausing/resuming, archiving and viewing version history. | 17 API tests + shared schema tests |
| Plan limit | Agents per organization = `max_agents` of the latest purchased plan, else platform default (1) | API test |
| Setup queue (staff) | `/admin/agent-setup`. Queue with a 24 h SLA and overdue highlighting. The task page shows the full config with per-field **copy buttons** and "copy all as text", and a **field-by-field diff** for updates. Staff can claim a task, tick the 6-item checklist, keep internal notes, ask the customer for changes (the customer sees the note), link the studio agent ID, run a free staff test call, then make it live. | API tests |
| Safety rules | Going live needs every checklist item ticked, a linked voice agent that has been **verified at the provider** and is **live in the studio**. One studio agent can never be linked to two Calling Agex agents or two organizations. While an update is being set up, the old version keeps calling. | API + DB tests |
| Provider concealment | Customers can read the caller number and live/paused state, but **cannot read the provider's agent ID at the database level** (column privileges). API responses are checked for it in tests. | DB + API tests |
| Voice provider adapter | `packages/providers`: HumanAwaaz client built from their documented API, with timeouts, GET-only retries, a 4-request concurrency cap, error mapping (401 → key problem, 402 → our pool empty, …) and a request log without phone numbers. | 8 contract tests against the fake API |
| Fake HumanAwaaz | Same 8 endpoints and shapes, with scenarios (outcomes, delays, errors, empty pool, busy agent). Used by CI and local demos: `pnpm --filter @agex/providers fake-server` | used by all provider/worker tests |
| Worker jobs | `agents.sync` (every 5 min): mirrors all studio agents, auto-pauses ours if unpublished and resumes when republished, flags deleted ones. `agents.verify_link`. `test_calls.send` / `test_calls.check`: place the call, find it in the call list, bill whole answered minutes, release the 5-minute reserve. A lost response is reconciled by checking, never by calling twice. An empty provider pool or revoked key **pauses calling platform-wide**. | 16 worker tests |
| Customer test calls | Requires the agent to be live. Indian numbers only. Allowed inside the org's calling window, max 10/day per org, 3/day to the same number, one at a time per agent. A 5-minute reserve is held. Shows result, duration, billed minutes, summary and transcript. | API + worker tests |
| Admin voice agents | `/admin/voice-agents`: every studio agent and which customer uses it, Sync now, and a platform-wide **resume calling** switch | build |

**Totals:** 178 automated tests pass (DB 48, API 65, shared 41, worker 16, providers 8).

## Needed from you
1. **HumanAwaaz API key** (`vk_…`), to put in the worker's environment on the server (never in the website or API). Until then, agent sync and test calls are switched off, and everything else works.
2. **Recharge balance**: HumanAwaaz recharge is manual (by email/WhatsApp). Keep a buffer, because when it hits zero, calling pauses platform-wide until you resume it in `/admin/voice-agents`.
3. Questions for HumanAwaaz (they affect Stage 5):
   - per-contact variables in bulk calls
   - rate limits and maximum numbers per request
   - do they retry no-answer/busy themselves?
   - can a test call run while a bulk job runs?
   - caller-ID series and DLT
   - written permission to resell / white-label

## How agent setup works day to day
1. The customer builds and submits an agent, and it appears in **Admin → Agent setup**.
2. Staff click **Start setup** and recreate the agent in the HumanAwaaz studio using the copy buttons, then publish it there.
3. Paste the studio agent ID into **Link**. Within seconds the worker verifies it and shows the caller number.
4. Run a **staff test call** (free), tick the checklist, then click **Make live**. The customer sees "Live" and can place test calls.
5. If something is missing, click **Ask for changes** and the customer sees your note.

## Not included (planned)
- Automatic emails (agent live, changes needed): need the email provider.
- Admin template editor: templates are seeded in the database; editing UI later.
- Campaigns, contacts and the call history table: Stage 5.
