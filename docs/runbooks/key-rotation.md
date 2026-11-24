# Provider API key rotation / suspected leak

**When:** before launch (keys used in development), on staff changes, or if a leak is suspected.

1. Regenerate the key in the provider's console (the old key stops working immediately).
2. On the VPS, update `HUMANAWAAZ_API_KEY` in the worker env file (`$ENV_DIR/worker.env`).
   Only the worker holds this key.
3. Restart the worker: `docker compose -p callingagex-production up -d worker`.
4. Verify: Admin → **System** shows a fresh worker heartbeat; Admin → **Voice agents** → "Sync
   now" succeeds.
5. If a leak is suspected, review provider usage in their console for calls we didn't make, and
   compare with our `provider_api_log` and calls for the same period.
6. Record what happened in the audit notes (an org note or a short incident write-up).
