# Voice engine: going live

How to switch calling to our own voice engine (on Plivo) and make the first real call.
Do it on **staging first**, then production. Nothing here touches armedias.com.

## 1. Accounts (owner)

1. **Plivo:** India account, KYC with the GST certificate, India data region and media anchoring
   on. Buy one 080 or 022 number (service/transactional calls only). Note the Auth ID and Auth
   Token (Console → Overview) and add balance.
2. **Sarvam** (speech): create an API key.
3. **Anthropic** (AI model): create an API key; add billing.
4. **VPS in Mumbai** (low latency to Indian phone networks and the speech service).

## 2. Cloudflare (subdomain only)

- WAF / Bot Fight: **skip** challenges for `callingagex.armedias.com/voice/*` and
  `/api/telephony/*` (the phone network can't solve challenges). Signed requests protect them.
- WebSockets: on (default).
- **Staging:** add a Cloudflare Access bypass for the same two paths.

## 3. Environment files on the server

Files live in `$BASE/<env>/` (see `infra/scripts/deploy.sh`). Generate one shared secret:
`openssl rand -hex 32`.

| File | Add |
|---|---|
| `api.env` | `PLIVO_AUTH_TOKEN`, `VOICE_STREAM_URL=wss://<host>/voice/stream`, `VOICE_STREAM_SECRET` |
| `voice.env` | `DATABASE_URL` (app role), `VOICE_STREAM_SECRET` (same), `ANTHROPIC_API_KEY`, `SARVAM_API_KEY` |
| `worker.env` | `PLIVO_AUTH_ID`, `PLIVO_AUTH_TOKEN`, `PLIVO_NUMBER=+9180…`, `PUBLIC_BASE_URL=https://<host>`, `ANTHROPIC_API_KEY` (post-call summaries) |

Optional in `worker.env`: `VOICE_CPS` (default 2, Plivo's limit), `VOICE_MAX_CONCURRENT`
(default 20), and the `COST_*` rates used for margin reports (see `apps/worker/.env.example`).
Remove `HUMANAWAAZ_API_KEY` from `worker.env`: with Plivo configured the old engine is off anyway.

Never commit these files or paste the values in chat.

## 4. Deploy

1. Database: migrations through `0015_voice_costs.sql` (already applied on the live database
   on 26 Nov 2026; `pnpm --filter @agex/db status` shows "pending: 0").
2. Deploy as usual (GitHub Actions → `infra/scripts/deploy.sh`). The `voice` container starts
   next to `api`, `worker` and `web`; nginx sends `/voice/` to it on the subdomain only.
3. Check: `curl https://<host>/voice/health` → `ok`. Worker log says
   `calling engine selected: voice dialer`.

## 5. First call

1. Sign in, create an agent, fill in greeting, disclosure and goals.
2. **Call me** with your own number. Within a few seconds the phone rings; the page shows the
   conversation live; afterwards the summary and minutes used.
3. Publish, upload a 2–3 number list of your own phones, launch a campaign inside calling hours.
4. Admin → Calls & billing review: the call appears with its transcript and summary. Admin →
   Dashboard and Reports: provider cost now uses real per-call costs.

If the phone doesn't ring: Admin → System (is calling paused?), Admin → Alerts, the worker log
(`could not place a call`), and Plivo Console → Logs → Calls (the answer URL must return 200).

## 6. Website sample calls

The homepage plays sample calls from `apps/web/public/samples/`. They are rendered with
placeholder Mac voices. Once `SARVAM_API_KEY` is available, re-render them with the product
voices and commit the new clips:

```bash
SARVAM_API_KEY=… pnpm --filter @agex/web samples
```

Edit the conversations in `apps/web/src/lib/call-samples.ts`, then re-run the command.
