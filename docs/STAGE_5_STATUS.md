# Stage 5 — Calling engine: status

**Date:** 22 Nov 2026 · Design: [DESIGN_STAGES_4-5.md](DESIGN_STAGES_4-5.md) §Stage 5 · Live database: migration `0005_calling` applied (ARMEDIAS tables unchanged; Calling Agex now has 39 tables in its own schema).

## What exists

| Area | Built | Verified by |
|---|---|---|
| Contacts | `/app/contacts`. Contacts (search, add, delete with personal data cleared, "do not call"), lists, **CSV import** (column auto-detection and preview, consent source, up to 50,000 rows/5 MB, row-level error report, uploaded file deleted after processing), do-not-call list. 10-digit numbers get +91; only Indian numbers at launch. | API + worker tests |
| Compliance gates | Checked at launch **and again for every batch**: org and platform do-not-call lists, opted-out contacts, withdrawn consent, max 2 calls per number per 24 h, a number never in two running campaigns at once, calling window ∩ platform hard window (09:00–21:00 IST) and days. Purpose is service / transactional / promotional; promotional is blocked until staff enable it per org (DLT). The customer accepts a versioned consent statement (stored with time, user and IP). | API + engine tests |
| Campaigns | `/app/campaigns`. Create, then review (who will be called, who is skipped and why, minutes estimate, balance), then launch. Pause, resume and stop. Live progress, the reason it is waiting (window, minutes, agent, platform), and a per-person result table. | API tests |
| Calling engine (worker) | One lane per voice agent, in batches of 25 (configurable). Minutes are **reserved before every batch**. The engine checks for a running job before sending, records the send time first, and **reconciles lost responses instead of resending**. It polls every 10 s and matches calls back to people. Answered calls are billed in whole minutes, once. Undialled numbers are re-queued only after confirming they were never called. It stops the provider job on Stop, Pause, window end or empty wallet. An empty provider pool or a job ended early **pauses calling platform-wide**. | 11 engine scenarios against the fake provider |
| Calls | `/app/calls` + call detail: summary, speaker-separated transcript (hidden below the org's transcript role setting), "do not call" button. Transcripts that arrive later are fetched automatically. A nightly backfill catches anything missed. | API tests |
| Staff | `/admin/campaigns` (stop any campaign, with a reason the customer sees), `/admin/calls` (calls needing a billing decision: charge / don't charge / internal), `/admin/system` (worker health, provider error rate, every lane's current batch), promotional switch on the org page, platform-wide do-not-call API | API tests |

**Totals:** 214 automated tests pass (DB 53, API 75, shared 51, worker 27, providers 8).

## Before the first real campaign
1. **HumanAwaaz API key in the worker's environment** (still pending). Without it the engine stays idle.
2. A **live agent** (Stage 4 flow) and **minutes in the wallet** (Stage 3).
3. ⚖️ Confirm with counsel the calling hours and whether your customers' campaigns are "service/transactional" vs "promotional" under TRAI rules. Default org window 10:00–19:00, platform hard limit 09:00–21:00.
4. Run one small real campaign to staff numbers first, and compare billed minutes with HumanAwaaz's minute meter (design §5.11 "real-provider smoke test").

## Known limits (from the provider or by choice)
- **No per-contact personalisation**: the HumanAwaaz bulk API accepts phone numbers only, so the agent can't use each person's name or amount due. Contact details are stored for when the provider adds this.
- **CSV only** (no XLSX yet): Excel users save as CSV.
- **One worker process** runs the engine (as in the deployment design).
- Opt-outs are marked by people (call page / contacts); automatic detection from summaries is planned.
- Emails (campaign finished, paused for minutes) need the email provider.
- If HumanAwaaz redials a no-answer number on its own, the second call is matched and billed (if answered) within 48 hours of the batch.
