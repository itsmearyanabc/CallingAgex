# Stage 9 — Public API & docs: status

**Date:** 22 Nov 2026 · Plan: [ROADMAP_STEPS.md](ROADMAP_STEPS.md) §Stage 9 and [SYSTEM_ARCHITECTURE_V2.md](SYSTEM_ARCHITECTURE_V2.md) §9 · Live database: migration `0009_public_api` applied. ARMEDIAS tables are unchanged (public 6, interns_portal 8). Calling Agex now has 53 tables.

## What exists

| Area | Built | Verified by |
|---|---|---|
| API access | Off by default. Staff switch it on per organization (Admin → organization → API access, with a reason, audited). A purchased plan with `api_access` in its features also turns it on. | API tests |
| API keys `/app/developers` | Admins and owners create keys named `cak_live_…`, **shown once**. Only a SHA-256 hash is stored. Scopes are `read` and `campaigns:write`; up to 10 active keys; revoke anytime. A key acts **on behalf of the admin who created it**. It stops working if they leave or lose admin rights, so there are no orphaned keys. "Last used" is tracked. Every action is audited as that person, with the key ID. | API tests (key works; revoked key fails; demoted owner's key fails; full key never stored or re-shown) |
| `/api/v1` endpoints | `GET /balance`, `GET /compliance`, `GET /agents`, `GET /agents/{id}`, `GET/POST /campaigns`, `GET /campaigns/{id}`, `POST /campaigns/{id}/launch\|pause\|resume\|stop`, `GET /calls` (cursor pagination, filters), `GET /calls/{id}` (transcript follows the org's transcript setting). Creating a campaign takes phone numbers directly (deduplicated, +91 added) and runs **the same checks as the dashboard**: consent statement, purpose and DLT, do-not-call, agent live, minutes. The campaign code was refactored so both paths share it. | **Contract tests**: every response is compared with the OpenAPI spec (no undocumented or missing fields) |
| Standards | `Idempotency-Key` on every POST (replays the first response for 24 h; a different body with the same key → 409). Standard error body `{error:{code,message,request_id}}`. **120 requests/min per key** with `X-RateLimit-*` headers. `Cache-Control: no-store`. | API tests |
| No provider leakage | Responses are built from our own columns only. Tests assert that no provider IDs, "provider" fields or the provider's name appear in any response, event or the OpenAPI file. | API + worker tests |
| Webhooks | Up to 5 endpoints per organization. Events: `call.completed` (once per call, when its billing is decided), `campaign.completed` (finished / stopped / failed), `balance.low`, plus `ping` via "Send test". Events are created by **database triggers**, so they can't be missed. Signed with **HMAC-SHA256** (`CallingAgex-Signature: t=…,v1=…`); the secret is shown once and can be rotated. Delivered by the worker every minute: 10 s timeout, no redirects, retried after 1, 5, 30, 120, 360, 720 and 1,440 min, then marked failed. **SSRF protection**: https only, and the resolved IP must be public, checked at every delivery. Delivery log with a manual retry in the dashboard. Webhooks work **without** API access (useful for dashboard users too). | Worker tests (signature verifiable by a receiver, retries, private addresses refused) |
| Docs `/docs` | Public, Calling Agex branded, generated from the **same OpenAPI 3.1 file** the tests use. Covers getting started (curl), authentication, errors, rate limits and idempotency, pagination, every endpoint with parameters and fields, webhook events and **signature verification samples in Node.js and Python**. Download at `/api/v1/openapi.json` for Postman or code generators. | Browser check |

**Totals:** 264 automated tests pass (DB 62, API 106, shared 53, worker 35, providers 8).

## Deliberately not included
- **Single-call endpoint** (`POST /v1/calls`): the provider only offers bulk jobs for real calls. A one-number campaign does the same job. We can add a wrapper later.
- **Customer-chosen webhook retries / event filtering by campaign**: not needed yet.
- Webhook secrets are stored readable in our database (needed to sign), in a table customers can't query directly. If the database leaked, rotate the secrets ("New secret" button).
- **Separate `api.` subdomain**: the API lives at `/api/v1` on the same domain (matches the domain decision). Moving it later only changes the docs' base URL.

## Your actions
1. **Cloudflare**: make sure Bot Fight Mode / challenges don't apply to `/api/v1/*` (machine traffic). Add a WAF skip rule for that path if needed.
2. Decide which plans include API access (Admin → Plans → features `api_access`), or switch it on per customer.
3. Read `/docs` once from a customer's point of view and tell me anything unclear.
