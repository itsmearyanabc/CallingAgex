# Plivo voice engine: design (replaces HumanAwaaz)

**Date:** 26 Nov 2026 · Status: **Phases 1–5 done** (migrations 0012–0015 live). 328 tests pass. Waiting on owner accounts to make the first real call: see [voice-engine-go-live.md](runbooks/voice-engine-go-live.md).

## Decision
HumanAwaaz is replaced by **Plivo for telephony plus our own voice-AI engine**. This is Plivo's documented developer path for voice agents (Call API → answer XML → `<Stream>` bidirectional audio to our WebSocket server).

Plivo's bundled "Voice AI Agent" ($0.03/min, Agent Studio) is configured in Plivo's console. Its docs show no API to create agents or place agent calls from another platform, and no white-label support, so it can't power *customer-built agents in our panel*. If Plivo confirms such an API later, only the engine adapter changes. Nothing customer-facing ever names Plivo or any AI vendor.

## Call path
```
Dialer (worker) ──POST /Call──▶ Plivo ──dials──▶ person answers
Plivo ──GET answer_url──▶ API (signed) ──XML <Stream bidirectional wss://…/voice/stream?t=token>
Plivo ◀═══ μ-law 8 kHz audio, both ways ═══▶ voice gateway (apps/voice, WebSocket)
   gateway: streaming STT ─▶ turn detection ─▶ Claude (streaming) ─▶ streaming TTS ─▶ playAudio
   barge-in: caller speaks during TTS ─▶ clearAudio + cancel LLM/TTS
Plivo ──hangup_url / machine_detection_url (signed)──▶ API ──▶ settle minutes, store transcript
```

## Latency budget (target < 1 s from end of caller speech to first audio back)
- Streaming STT with endpointing: ~150–250 ms after speech ends.
- Claude **Haiku 5.5**, streaming, low effort, short prompt with cached prefix: first sentence in ~300–450 ms.
- Streaming TTS of the first sentence (not the whole reply): ~150–200 ms to first audio.
- The gateway runs **in India** (VPS region) next to Plivo India media. Model calls stream sentence by sentence.
- Post-call summary and outcome extraction run with **Claude Opus 5.5** after hangup (latency doesn't matter there).

## Speech
STT and TTS are adapters (`SpeechToText`, `TextToSpeech`). The first adapter is **Sarvam**: Hindi, English, Hinglish and Indian languages, and Plivo has an integration guide for it. Plivo's Koyal TTS can be added as a second adapter.

## Phases
1. **Telephony:** Plivo REST client (place, get, hang up a call), simulator for tests, signed callbacks (answer, hangup, machine detection, stream status), call-session table. *(this step)*
2. **Voice gateway** (`apps/voice`): WebSocket server, μ-law audio, STT/LLM/TTS pipeline, barge-in, agent tools (end call, record answer, transfer to human), live transcript.
3. **Dialer:** per-call dispatch replacing HumanAwaaz chunks, respecting Plivo CPS (2) and concurrency (50) per account. Calling windows, do-not-call and frequency checks as today. Voicemail detection (`machine_detection`).
4. **Self-serve agents:** customers create, test (call their own phone) and publish agents with no staff queue. Per-contact variables (`{{name}}`, any CSV column) in the script.
5. **Billing & cleanup:** bill answered talk time per started minute from our own timestamps, cross-checked with Plivo `bill_duration`. Record real cost per call (telephony + speech + model) for margin reports. Remove HumanAwaaz code. Deploy the voice container (wss route in the subdomain's nginx only).

## Owner actions
- **Plivo:** India-region account, KYC (GST certificate), rent an 080/022 number (service and transactional calls only). Then put `PLIVO_AUTH_ID`, `PLIVO_AUTH_TOKEN` and `PLIVO_NUMBER` in the API and worker env files.
- **Sarvam:** account and API key (`SARVAM_API_KEY`) for the voice env.
- **Anthropic:** API key (`ANTHROPIC_API_KEY`) for the voice env.
- **VPS region:** confirm it is in India (Mumbai). If not, run the voice container on a small Mumbai VM.

## Phase 2: what was built (voice gateway, `apps/voice`)
- **WebSocket server** at `/voice/stream?vc=…&t=…`. The signed token proves the stream belongs to a call we placed; anything else gets 403. Only calls that are live right now are accepted.
- **Speech:** Sarvam realtime STT (`saaras:v4`, μ-law 8 kHz in, VAD end-of-speech) and streaming TTS (`bulbul:v4-flash`, μ-law 8 kHz out), so there's no audio conversion. Speech services are opened as soon as the stream connects, before Plivo's start message.
- **Conversation:** Claude Haiku 5.5 at low effort, agent instructions cached, contact details in a separate block. Strict tools: `save_answer`, `set_outcome`, `end_call`. Replies stream into speech **sentence by sentence** (a "3.5" or "Rs.500" never splits mid-number).
- **Turn-taking:**
  - **Opening:** the line is spoken immediately with the contact's name (no model wait).
  - **Barge-in:** when the caller starts talking, Plivo's queued audio is cleared, the model's reply is cancelled, and the model is told what was actually said.
  - **Silence:** "are you still there?" after 9 s, then a polite goodbye.
  - **Limits:** hard call time limit (`VOICE_MAX_CALL_SECONDS`).
  - **Hanging up:** only after the goodbye has *finished playing* (Plivo checkpoints).
- **Compliance:**
  - **Opt-outs:** "don't call me again" adds the number to the organization's do-not-call list and marks the contact opted out, immediately.
  - **AI disclosure:** the agent's disclosure line is part of the opening.
  - **Honesty:** it answers honestly if asked whether it's an AI.
- **Saved per call:** transcript (agent/caller turns), answers, outcome and notes, why the call ended.
- **Deploy:** `voice` container (384 MB, 0.75 CPU, 30 s grace so live calls finish during deploys). Ports 4300 (prod) / 4400 (staging) on 127.0.0.1. nginx `location /voice/` on the **callingagex server blocks only**. CI builds `callingagex-voice`.

### Before the first real call
- Put the env values in `voice.env` (see `apps/voice/.env.example`): `VOICE_STREAM_SECRET` (same as the API's), `ANTHROPIC_API_KEY`, `SARVAM_API_KEY`.
- **Cloudflare:** make sure bot protection doesn't challenge `/voice/*` or `/api/telephony/*`. On **staging**, add a Cloudflare Access *bypass* for those two paths (Plivo can't log in).
- **Check by ear:** Sarvam speaker names (`SARVAM_VOICE_FEMALE`/`MALE`) and real end-to-end latency. Tuning knobs: VAD sensitivity, sentence split length, model effort.

## Phase 3: what was built (dialer, worker)
- **When it runs:** when `PLIVO_AUTH_ID`, `PLIVO_AUTH_TOKEN`, `PLIVO_NUMBER` and `PUBLIC_BASE_URL` are set in the worker env, the dialer replaces the old provider's engine. It runs every second.
- **Limits:** at most `VOICE_CPS` new calls per second (Plivo India default 2) and `VOICE_MAX_CONCURRENT` live calls (default 20; Plivo allows 50). Campaigns take turns, so one big list can't starve the others.
- **Checks before every call:**
  - platform pause, agent live, account active;
  - calling window (campaign ∩ platform hard window, stops starting calls 10 min before closing);
  - do-not-call (organization and platform);
  - contact opted out;
  - 24-hour frequency cap;
  - the number isn't already on a live call.
- **Prepaid:** the campaign's estimated minutes are reserved **before** the phone rings. If minutes run out, the campaign waits ("waiting for minutes"), and the customer is notified.
- **Call setup:** each call is placed with signed callback URLs and voicemail detection, a 30 s ring timeout and a 15-minute limit.
- **Failure handling:**
  - throttling or a network error puts the contact back for the next second;
  - bad credentials (401) or no Plivo balance (402) **pause calling platform-wide** and give the minutes back.
- **After each call, exactly once:**
  - **Billing:** answered calls are billed per started minute from Plivo's billed duration, falling back to the callback duration. Unanswered, busy, failed and voicemail calls are free. Unused reserved minutes go back immediately.
  - **Records:** the call goes into call history with its transcript, which also fires the `call.completed` webhook and updates analytics. The contact's status and last-call fields are updated.
  - **Campaign:** marked completed when nobody is left.
- **Safety sweep** (every 5 min): finalizes ended calls whose job was lost, and closes calls with no provider report after 20 minutes (returning their minutes).
- **Cost:** the Plivo account row sets the cost per minute used for margin reports (₹2.00 estimate for telephony, speech and AI); adjust it once real bills arrive.

## Phase 4: what was built (self-serve agents and test calls)

Self-serve is on whenever the voice engine is configured (the API has the telephony settings). Without it, agents keep the old "submit for setup" flow.

- **Publish** (`POST /orgs/:org/agents/:id/publish`, managers only):
  - the draft must pass the same completeness checks as a submission;
  - it goes live at once: the old live version (and anything waiting in the staff queue) is superseded, and open setup tasks for it are cancelled;
  - recorded in the audit log.
- **Test call** (`POST /orgs/:org/agents/:id/voice-test`, "Call me"):
  - rings the customer's own phone with the unpublished draft or the live version, so they can try changes before publishing;
  - checks: calling paused platform-wide, the organization's calling window, daily test-call limit, 3 calls per number per day, one test call at a time, do-not-call, valid Indian number;
  - prepaid: 3 minutes are reserved first; the call is cut at 3 minutes; unused minutes go back when it ends;
  - the customer's name (optional) fills `{{name}}` / `{{first_name}}` in the script (`voice_calls.contact_vars`);
  - no voicemail detection (the customer expects their own phone to ring);
  - test calls are billed like other calls but don't appear in campaign call history.
- **Worker** (`voice.test_call` job): places the call with the same Plivo code as the dialer. If it can't be placed (or the engine isn't configured), the call is closed and the minutes go back at once.
- **Live view** (`GET /orgs/:org/voice-calls/:id`): the agent page polls every 1.5 s and shows the conversation as it happens (agent and caller lines), then the result, answers collected, duration and minutes used. The last 10 test calls are listed with a "View" link.
- **Web:** the agent page shows **Publish** / **Publish changes** instead of "Submit for setup", and the test-call panel as soon as a draft exists.

## Phase 5: what was built (costs, summaries, cutover)

- **Real cost per call** (`voice_calls.cost_paise`, `cost_breakdown`): the voice gateway records
  what each call used (AI model tokens, seconds of caller audio sent to speech recognition,
  characters spoken). At finalize the worker adds telephony (Plivo's reported amount, or an
  estimate per connected minute) and prices everything with configurable rates (`COST_*`).
  The ledger's cost per minute for the call is the real cost, so margin reports use it.
- **Post-call summary** (Claude Opus 5.5): 1–3 plain-English sentences, written before billing so
  the `call.completed` webhook and call history carry it. A failed summary never blocks billing
  (`summary_state = failed`; the agent's own notes are kept).
- **Transcript order:** lines are saved one after another (a fix found by tests under load).
- **Cutover:**
  - the Plivo account is the default (cost estimates, provider balance); the old account stays;
  - campaigns launch without an outside calling agent when the voice engine is on;
  - the old "submit for setup" and old test calls are switched off while agents are self-serve;
  - old-provider code stays (inert without its key) so nothing in the database is removed.
- **Website:** new theme (warm neutrals, orange-red accent, Plus Jakarta Sans), a placeholder logo
  (voice-wave mark + "callingagex"), light/dark switch, and a homepage with playable sample
  calls (transcript lights up as it plays), sample library, "why it sounds human" and calling
  rules sections.

