Intentionally empty.

Calling Agex migrations live in `packages/db/migrations` and are applied with `pnpm db:migrate`
as the `callingagex_app` role. They are tracked in `callingagex.schema_migrations`, separate
from the shared ARMEDIAS project's Supabase migration history.
