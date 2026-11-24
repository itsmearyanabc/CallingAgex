-- 0001 — foundation objects for Calling Agex.
-- Runs as callingagex_app; everything lives in the callingagex schema.

-- Shared trigger function: keeps updated_at current on mutable tables.
create or replace function callingagex.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Worker liveness, read by the API readiness check (/api/ready?worker=1).
create table if not exists callingagex.worker_heartbeats (
  worker_id    text primary key check (length(worker_id) between 1 and 200),
  last_beat_at timestamptz not null default now(),
  version      text not null default 'dev' check (length(version) <= 100)
);

-- RLS on from day one. No policies: only the app role (table owner) reads/writes it.
alter table callingagex.worker_heartbeats enable row level security;
