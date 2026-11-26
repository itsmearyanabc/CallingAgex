-- 0012 — our own voice engine on Plivo telephony: one row per call we place. Additive only.

create table callingagex.voice_calls (
  id                    uuid primary key default gen_random_uuid(),
  org_id                uuid not null references callingagex.organizations (id),
  agent_id              uuid not null references callingagex.agents (id),
  agent_version_id      uuid references callingagex.agent_versions (id),
  campaign_id           uuid references callingagex.campaigns (id),
  recipient_id          uuid references callingagex.campaign_recipients (id),
  purpose               text not null check (purpose in ('campaign', 'test')),
  to_number             text not null check (to_number ~ '^\+[1-9][0-9]{6,14}$'),
  from_number           text not null,
  -- Who started it (test calls) — for audit.
  created_by            uuid,
  status                text not null default 'queued' check (status in (
                          'queued', 'dialing', 'ringing', 'in_progress', 'completed',
                          'no_answer', 'busy', 'failed', 'canceled', 'voicemail')),
  provider              text not null default 'plivo',
  request_uuid          text unique,
  call_uuid             text unique,
  machine_detected      boolean not null default false,
  answered_at           timestamptz,
  ended_at              timestamptz,
  duration_seconds      integer check (duration_seconds >= 0),
  bill_duration_seconds integer check (bill_duration_seconds >= 0),
  hangup_cause          text check (char_length(hangup_cause) <= 100),
  -- Conversation, filled by the voice gateway: [{role, text, at}]
  transcript            jsonb not null default '[]'::jsonb,
  outcome               jsonb,
  summary               text check (char_length(summary) <= 4000),
  -- Real costs in paise for margin reports (telephony, speech, model), filled after the call.
  cost_breakdown        jsonb,
  -- The final billed record, once finalized.
  call_id               uuid references callingagex.calls (id),
  finalized_at          timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create index voice_calls_org_idx on callingagex.voice_calls (org_id, created_at desc);
create index voice_calls_active_idx on callingagex.voice_calls (status) where status in ('queued', 'dialing', 'ringing', 'in_progress');
create index voice_calls_unfinalized_idx on callingagex.voice_calls (ended_at) where finalized_at is null and ended_at is not null;
create trigger voice_calls_updated_at before update on callingagex.voice_calls
  for each row execute function callingagex.set_updated_at();

-- Every telephony callback, stored as received (debugging, disputes, reconciliation).
create table callingagex.telephony_events (
  id            bigint generated always as identity primary key,
  provider      text not null,
  event         text not null check (char_length(event) <= 60),
  voice_call_id uuid references callingagex.voice_calls (id),
  call_uuid     text,
  payload       jsonb not null,
  received_at   timestamptz not null default now()
);
create index telephony_events_call_idx on callingagex.telephony_events (voice_call_id, received_at);

alter table callingagex.voice_calls enable row level security;
alter table callingagex.telephony_events enable row level security;
