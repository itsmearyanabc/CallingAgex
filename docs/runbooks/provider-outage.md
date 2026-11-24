# Provider outage or errors

**You notice:** alert "Provider errors: N of M requests failed", campaigns waiting, test calls failing.

1. Admin → **System**: check the 15-minute error count and the lanes (consecutive errors).
2. Check the provider's status/console; confirm with their support if it persists.
3. Leave campaigns alone: lanes back off and retry by themselves, and nobody is dialled twice.
4. If errors are 401/402, calling is paused automatically. See [key-rotation.md](key-rotation.md) or
   [pool-low.md](pool-low.md).
5. After recovery: the nightly backfill catches missed call results. To run it sooner, restart
   the worker (it is safe). Then check Admin → **Calls & billing review** for calls needing a decision.
