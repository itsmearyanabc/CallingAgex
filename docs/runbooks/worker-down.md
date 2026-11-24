# Worker down

**You notice:** critical alert "Worker silent for N s" (raised by the API's watchdog).

1. On the VPS: `docker compose -p callingagex-production ps` and `… logs --tail 200 worker`.
2. Restart: `docker compose -p callingagex-production up -d worker`. Restarting is always safe:
   batches in flight are reconciled, never re-sent blindly.
3. Common causes: database unreachable (check Supabase status), out of memory (worker limit
   384 MB; check `docker stats`), a bad deploy (see [bad-deploy.md](bad-deploy.md)).
4. The alert resolves itself within ~5 minutes of the worker reporting in again.
