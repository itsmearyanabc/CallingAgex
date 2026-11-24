-- 0007 — admin panel & launch readiness: staff alerts, org notes and tags, terms acceptances,
-- and an index for the transcript retention purge. Additive only.

-- ---------------------------------------------------------------------------------- staff alerts
-- One row per problem. `key` identifies the condition (e.g. 'pool_coverage'); while a problem
-- is open the same key is updated rather than duplicated. It resolves itself when the
-- condition clears.
create table callingagex.staff_alerts (
  id           uuid primary key default gen_random_uuid(),
  key          text not null check (char_length(key) <= 100),
  severity     text not null check (severity in ('info', 'warning', 'critical')),
  title        text not null check (char_length(title) <= 200),
  body         text check (char_length(body) <= 2000),
  first_seen   timestamptz not null default now(),
  last_seen    timestamptz not null default now(),
  notified_at  timestamptz,
  resolved_at  timestamptz,
  acknowledged_by uuid,
  acknowledged_at timestamptz
);
create unique index staff_alerts_open_key on callingagex.staff_alerts (key) where resolved_at is null;
create index staff_alerts_recent_idx on callingagex.staff_alerts (first_seen desc);

-- ---------------------------------------------------------------------------------- org notes & tags
create table callingagex.org_notes (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references callingagex.organizations (id),
  author_id  uuid not null,
  body       text not null check (char_length(body) between 1 and 5000),
  created_at timestamptz not null default now()
);
create index org_notes_org_idx on callingagex.org_notes (org_id, created_at desc);

-- Tags live in their own staff-only table: customers can read their organizations row.
create table callingagex.org_staff_tags (
  org_id     uuid primary key references callingagex.organizations (id),
  tags       text[] not null default '{}' check (cardinality(tags) <= 20),
  updated_by uuid,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------------- legal
create table callingagex.terms_acceptances (
  user_id     uuid not null,
  doc         text not null check (doc in ('terms', 'privacy', 'acceptable_use', 'refunds', 'dpa')),
  version     text not null check (char_length(version) <= 40),
  accepted_at timestamptz not null default now(),
  ip          inet,
  user_agent  text check (char_length(user_agent) <= 300),
  primary key (user_id, doc, version)
);

-- ---------------------------------------------------------------------------------- retention
create index calls_retention_idx on callingagex.calls (org_id, provider_created_at)
  where transcript_state = 'available';

-- ---------------------------------------------------------------------------------- RLS
-- Staff-only tables: no customer role grants, so only the API's service connection reads them.
alter table callingagex.staff_alerts enable row level security;
alter table callingagex.org_notes enable row level security;
alter table callingagex.org_staff_tags enable row level security;
alter table callingagex.terms_acceptances enable row level security;

grant select on callingagex.terms_acceptances to callingagex_user;
create policy terms_acceptances_select on callingagex.terms_acceptances
  for select to callingagex_user using (user_id = callingagex.current_user_id());
