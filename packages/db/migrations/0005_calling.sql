-- 0005 — contacts, do-not-call list, campaigns, the dispatch engine's state, and call records.

alter table callingagex.platform_settings
  add column chunk_size          integer not null default 25 check (chunk_size between 1 and 500),
  add column frequency_cap_24h   integer not null default 2 check (frequency_cap_24h between 1 and 20),
  add column hard_window_start   time not null default '09:00',
  add column hard_window_end     time not null default '21:00',
  add column max_import_rows     integer not null default 50000 check (max_import_rows between 1 and 1000000),
  add constraint platform_settings_hard_window check (hard_window_start < hard_window_end);

-- Promotional calls need DLT registration etc.; staff enable them per organization after checking.
alter table callingagex.organizations
  add column promotional_allowed boolean not null default false;

-- ---------------------------------------------------------------------------------- contacts
create table callingagex.contacts (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references callingagex.organizations (id),
  phone_e164      text not null check (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  name            text check (char_length(name) <= 120),
  email           extensions.citext check (char_length(email) <= 200),
  attributes      jsonb not null default '{}'::jsonb,
  consent_status  text not null default 'unknown' check (consent_status in ('unknown', 'obtained', 'withdrawn')),
  consent_source  text check (char_length(consent_source) <= 200),
  consent_at      timestamptz,
  opted_out_at    timestamptz,
  last_call_status text,
  last_called_at  timestamptz,
  call_count      integer not null default 0,
  deleted_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index contacts_org_phone_unique on callingagex.contacts (org_id, phone_e164) where deleted_at is null;
create index contacts_org_created_idx on callingagex.contacts (org_id, created_at desc) where deleted_at is null;
create index contacts_name_trgm_idx on callingagex.contacts using gin (name extensions.gin_trgm_ops);
create trigger contacts_updated_at before update on callingagex.contacts
  for each row execute function callingagex.set_updated_at();

create table callingagex.contact_lists (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references callingagex.organizations (id),
  name        text not null check (char_length(name) between 1 and 100),
  description text check (char_length(description) <= 500),
  created_by  uuid not null,
  archived_at timestamptz,
  created_at  timestamptz not null default now()
);
create index contact_lists_org_idx on callingagex.contact_lists (org_id) where archived_at is null;

create table callingagex.contact_list_members (
  list_id    uuid not null references callingagex.contact_lists (id),
  contact_id uuid not null references callingagex.contacts (id),
  org_id     uuid not null references callingagex.organizations (id),
  added_at   timestamptz not null default now(),
  primary key (list_id, contact_id)
);
create index contact_list_members_contact_idx on callingagex.contact_list_members (contact_id);

create table callingagex.contact_imports (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references callingagex.organizations (id),
  list_id           uuid references callingagex.contact_lists (id),
  file_name         text not null check (char_length(file_name) <= 200),
  status            text not null default 'queued' check (status in ('queued', 'processing', 'completed', 'failed')),
  column_mapping    jsonb not null,
  options           jsonb not null default '{}'::jsonb,
  raw_csv           text,
  total_rows        integer not null default 0,
  imported          integer not null default 0,
  updated           integer not null default 0,
  invalid           integer not null default 0,
  duplicate_in_file integer not null default 0,
  suppressed        integer not null default 0,
  report            jsonb not null default '[]'::jsonb,
  error             text,
  created_by        uuid not null,
  started_at        timestamptz,
  finished_at       timestamptz,
  created_at        timestamptz not null default now()
);
create index contact_imports_org_idx on callingagex.contact_imports (org_id, created_at desc);

-- Do-not-call list. org_id null = platform-wide (complaints, legal).
create table callingagex.suppression_entries (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid references callingagex.organizations (id),
  phone_e164  text not null check (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  reason      text not null check (reason in ('opt_out', 'complaint', 'dnd_request', 'invalid', 'manual', 'legal')),
  source      text not null check (source in ('customer', 'staff', 'call', 'import', 'api')),
  note        text check (char_length(note) <= 500),
  created_by  uuid,
  created_at  timestamptz not null default now()
);
create unique index suppression_entries_unique
  on callingagex.suppression_entries (coalesce(org_id, '00000000-0000-0000-0000-000000000000'::uuid), phone_e164);
create index suppression_entries_phone_idx on callingagex.suppression_entries (phone_e164);

-- ---------------------------------------------------------------------------------- campaigns
create table callingagex.campaigns (
  id                    uuid primary key default gen_random_uuid(),
  org_id                uuid not null references callingagex.organizations (id),
  agent_id              uuid not null references callingagex.agents (id),
  name                  text not null check (char_length(name) between 2 and 100),
  status                text not null default 'draft'
                          check (status in ('draft', 'scheduled', 'running', 'paused', 'completed', 'stopped', 'failed')),
  blocked_reason        text,
  purpose               text not null check (purpose in ('service', 'transactional', 'promotional')),
  compliance_ack        jsonb,
  source_list_ids       uuid[] not null default '{}',
  schedule_start_at     timestamptz,
  window_start          time not null default '10:00',
  window_end            time not null default '19:00',
  days_of_week          smallint[] not null default '{1,2,3,4,5,6}',
  est_minutes_per_call  integer not null default 2 check (est_minutes_per_call between 1 and 10),
  created_by            uuid not null,
  started_at            timestamptz,
  completed_at          timestamptz,
  stopped_by            uuid,
  stop_reason           text check (char_length(stop_reason) <= 500),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint campaigns_window_order check (window_start < window_end)
);
create index campaigns_org_idx on callingagex.campaigns (org_id, created_at desc);
create index campaigns_active_idx on callingagex.campaigns (agent_id, started_at) where status in ('running', 'scheduled');
create trigger campaigns_updated_at before update on callingagex.campaigns
  for each row execute function callingagex.set_updated_at();

create table callingagex.campaign_recipients (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references callingagex.organizations (id),
  campaign_id  uuid not null references callingagex.campaigns (id),
  contact_id   uuid references callingagex.contacts (id),
  phone_e164   text not null,
  name         text,
  status       text not null default 'pending' check (status in (
                 'pending', 'skipped', 'queued', 'dispatched', 'answered', 'no_answer', 'busy',
                 'failed', 'no_result', 'canceled')),
  skip_reason  text,
  chunk_id     uuid,
  attempts     smallint not null default 0,
  best_call_id uuid,
  updated_at   timestamptz not null default now(),
  unique (campaign_id, phone_e164)
);
create index campaign_recipients_status_idx on callingagex.campaign_recipients (campaign_id, status);
create index campaign_recipients_chunk_idx on callingagex.campaign_recipients (chunk_id) where chunk_id is not null;
create index campaign_recipients_phone_idx on callingagex.campaign_recipients (org_id, phone_e164);

-- One lane per voice agent: the provider allows only one bulk job per agent at a time.
create table callingagex.agent_lanes (
  provider_agent_id  uuid primary key references callingagex.provider_agents (id),
  org_id             uuid not null references callingagex.organizations (id),
  active_chunk_id    uuid,
  next_action_at     timestamptz not null default now(),
  consecutive_errors integer not null default 0,
  updated_at         timestamptz not null default now()
);

create table callingagex.dispatch_chunks (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references callingagex.organizations (id),
  campaign_id         uuid not null references callingagex.campaigns (id),
  provider_agent_id   uuid not null references callingagex.provider_agents (id),
  seq                 integer not null,
  status              text not null default 'prepared' check (status in (
                        'prepared', 'sending', 'sent', 'provider_finished', 'closed', 'send_failed', 'canceled')),
  numbers_count       integer not null check (numbers_count > 0),
  hold_id             uuid references callingagex.credit_holds (id),
  send_attempts       smallint not null default 0,
  sent_at             timestamptz,
  provider_state      text,
  provider_total      integer,
  provider_dispatched integer,
  provider_failed     integer,
  short_done          boolean not null default false,
  stop_requested      boolean not null default false,
  close_deadline      timestamptz,
  closed_at           timestamptz,
  error_code          text,
  created_at          timestamptz not null default now(),
  unique (campaign_id, seq)
);
create index dispatch_chunks_agent_idx on callingagex.dispatch_chunks (provider_agent_id, sent_at desc);

-- ---------------------------------------------------------------------------------- calls
create table callingagex.calls (
  id                    uuid primary key default gen_random_uuid(),
  org_id                uuid not null references callingagex.organizations (id),
  provider_account_id   uuid not null references callingagex.provider_accounts (id),
  provider_agent_id     uuid not null references callingagex.provider_agents (id),
  agent_id              uuid references callingagex.agents (id),
  provider_call_id      text not null,
  origin                text not null check (origin in ('campaign', 'orphan')),
  campaign_id           uuid references callingagex.campaigns (id),
  recipient_id          uuid references callingagex.campaign_recipients (id),
  chunk_id              uuid references callingagex.dispatch_chunks (id),
  to_number             text not null,
  status                text not null check (status in ('answered', 'no_answer', 'busy', 'failed')),
  provider_status_raw   text,
  duration_seconds      integer,
  billed_minutes        integer not null default 0,
  billing_state         text not null default 'pending'
                          check (billing_state in ('pending', 'settled', 'not_billable', 'review', 'internal')),
  billing_note          text,
  provider_created_at   timestamptz not null,
  summary               text,
  transcript            text,
  transcript_state      text not null default 'none'
                          check (transcript_state in ('none', 'pending', 'available', 'unavailable', 'purged')),
  transcript_attempts   smallint not null default 0,
  next_transcript_check timestamptz,
  ingested_at           timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (provider_account_id, provider_call_id)
);
create index calls_org_idx on callingagex.calls (org_id, provider_created_at desc);
create index calls_campaign_idx on callingagex.calls (campaign_id, provider_created_at) where campaign_id is not null;
create index calls_number_idx on callingagex.calls (org_id, to_number, provider_created_at desc);
create index calls_review_idx on callingagex.calls (billing_state) where billing_state in ('pending', 'review');
create index calls_transcript_idx on callingagex.calls (next_transcript_check) where transcript_state = 'pending';
create trigger calls_updated_at before update on callingagex.calls
  for each row execute function callingagex.set_updated_at();

-- ---------------------------------------------------------------------------------- RLS (customer reads)
alter table callingagex.contacts enable row level security;
alter table callingagex.contact_lists enable row level security;
alter table callingagex.contact_list_members enable row level security;
alter table callingagex.contact_imports enable row level security;
alter table callingagex.suppression_entries enable row level security;
alter table callingagex.campaigns enable row level security;
alter table callingagex.campaign_recipients enable row level security;
alter table callingagex.agent_lanes enable row level security;
alter table callingagex.dispatch_chunks enable row level security;
alter table callingagex.calls enable row level security;

grant select on callingagex.contacts to callingagex_user;
grant select on callingagex.contact_lists to callingagex_user;
grant select on callingagex.contact_list_members to callingagex_user;
-- Imports: never expose the raw uploaded file back through queries.
grant select (id, org_id, list_id, file_name, status, total_rows, imported, updated, invalid,
              duplicate_in_file, suppressed, report, error, created_by, started_at, finished_at, created_at)
  on callingagex.contact_imports to callingagex_user;
grant select on callingagex.suppression_entries to callingagex_user;
grant select on callingagex.campaigns to callingagex_user;
grant select on callingagex.campaign_recipients to callingagex_user;
-- Calls: everything except internal billing notes.
grant select (id, org_id, agent_id, campaign_id, recipient_id, to_number, status, duration_seconds,
              billed_minutes, provider_created_at, summary, transcript, transcript_state, origin)
  on callingagex.calls to callingagex_user;

create policy contacts_select on callingagex.contacts
  for select to callingagex_user using (callingagex.has_org_role(org_id, 'member'));
create policy contact_lists_select on callingagex.contact_lists
  for select to callingagex_user using (callingagex.has_org_role(org_id, 'member'));
create policy contact_list_members_select on callingagex.contact_list_members
  for select to callingagex_user using (callingagex.has_org_role(org_id, 'member'));
create policy contact_imports_select on callingagex.contact_imports
  for select to callingagex_user using (callingagex.has_org_role(org_id, 'manager'));
create policy suppression_select on callingagex.suppression_entries
  for select to callingagex_user using (org_id is not null and callingagex.has_org_role(org_id, 'member'));
create policy campaigns_select on callingagex.campaigns
  for select to callingagex_user using (callingagex.has_org_role(org_id, 'viewer'));
create policy campaign_recipients_select on callingagex.campaign_recipients
  for select to callingagex_user using (callingagex.has_org_role(org_id, 'member'));
create policy calls_select on callingagex.calls
  for select to callingagex_user using (callingagex.has_org_role(org_id, 'member'));
