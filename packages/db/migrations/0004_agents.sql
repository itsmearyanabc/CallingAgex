-- 0004 — AI agents built in the Calling Agex panel, the staff setup queue, the voice-provider
-- link, and test calls.
--
-- Customers never see provider identifiers: provider_agents.external_agent_id is not granted to
-- callingagex_user (column-level privileges), so it cannot leak through any customer query.

alter table callingagex.platform_settings
  add column default_max_agents  integer not null default 1 check (default_max_agents between 0 and 1000),
  add column setup_sla_hours     integer not null default 24 check (setup_sla_hours between 1 and 720),
  add column test_calls_per_day  integer not null default 10 check (test_calls_per_day between 0 and 1000);

-- ---------------------------------------------------------------------------------- templates
create table callingagex.agent_templates (
  id          uuid primary key default gen_random_uuid(),
  use_case    text not null,
  language    text not null check (language in ('english', 'hindi', 'hinglish')),
  name        text not null check (char_length(name) between 2 and 80),
  description text check (char_length(description) <= 300),
  config      jsonb not null,
  is_active   boolean not null default true,
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create trigger agent_templates_updated_at before update on callingagex.agent_templates
  for each row execute function callingagex.set_updated_at();

-- ---------------------------------------------------------------------------------- agents
create table callingagex.agents (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references callingagex.organizations (id),
  display_name      text not null check (char_length(display_name) between 2 and 60),
  status            text not null default 'draft' check (status in (
                      'draft', 'submitted', 'in_setup', 'changes_requested',
                      'live', 'update_pending', 'paused', 'archived')),
  live_version_id   uuid,
  pending_version_id uuid,
  draft_version_id  uuid,
  paused_reason     text check (paused_reason in ('customer', 'platform')),
  created_by        uuid not null,
  archived_at       timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index agents_org_idx on callingagex.agents (org_id) where archived_at is null;
create trigger agents_updated_at before update on callingagex.agents
  for each row execute function callingagex.set_updated_at();

create table callingagex.agent_versions (
  id                    uuid primary key default gen_random_uuid(),
  agent_id              uuid not null references callingagex.agents (id),
  org_id                uuid not null references callingagex.organizations (id),
  version_no            integer not null check (version_no > 0),
  config                jsonb not null,
  config_schema_version integer not null default 1,
  status                text not null default 'draft' check (status in (
                          'draft', 'submitted', 'in_setup', 'changes_requested',
                          'live', 'superseded', 'withdrawn')),
  staff_note            text check (char_length(staff_note) <= 2000),
  created_by            uuid not null,
  submitted_by          uuid,
  submitted_at          timestamptz,
  applied_by            uuid,
  applied_at            timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (agent_id, version_no)
);
create trigger agent_versions_updated_at before update on callingagex.agent_versions
  for each row execute function callingagex.set_updated_at();

alter table callingagex.agents
  add constraint agents_live_version_fk foreign key (live_version_id) references callingagex.agent_versions (id),
  add constraint agents_pending_version_fk foreign key (pending_version_id) references callingagex.agent_versions (id),
  add constraint agents_draft_version_fk foreign key (draft_version_id) references callingagex.agent_versions (id);

-- Derives an agent's status from its version pointers, so it can never drift.
create or replace function callingagex.refresh_agent_status(p_agent uuid)
returns text
language plpgsql
set search_path = ''
as $$
declare
  a callingagex.agents;
  pending_status text;
  v_status text;
begin
  select * into a from callingagex.agents where id = p_agent for update;
  if a.pending_version_id is not null then
    select status into pending_status from callingagex.agent_versions where id = a.pending_version_id;
  end if;
  v_status := case
    when a.archived_at is not null then 'archived'
    when a.live_version_id is not null and a.paused_reason is not null then 'paused'
    when a.live_version_id is not null and a.pending_version_id is not null then 'update_pending'
    when a.live_version_id is not null then 'live'
    when pending_status in ('submitted', 'in_setup', 'changes_requested') then pending_status
    else 'draft'
  end;
  update callingagex.agents set status = v_status where id = p_agent and status <> v_status;
  return v_status;
end;
$$;

-- ---------------------------------------------------------------------------------- setup queue
create table callingagex.agent_setup_tasks (
  id               uuid primary key default gen_random_uuid(),
  agent_id         uuid not null references callingagex.agents (id),
  agent_version_id uuid not null references callingagex.agent_versions (id),
  org_id           uuid not null references callingagex.organizations (id),
  kind             text not null check (kind in ('new_agent', 'update')),
  status           text not null default 'open'
                     check (status in ('open', 'in_progress', 'waiting_customer', 'done', 'cancelled')),
  assignee         uuid,
  due_at           timestamptz not null,
  checklist        jsonb not null default '{}'::jsonb,
  internal_notes   text check (char_length(internal_notes) <= 5000),
  closed_at        timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create unique index agent_setup_tasks_one_active_per_version
  on callingagex.agent_setup_tasks (agent_version_id)
  where status in ('open', 'in_progress', 'waiting_customer');
create index agent_setup_tasks_queue_idx on callingagex.agent_setup_tasks (status, due_at);
create trigger agent_setup_tasks_updated_at before update on callingagex.agent_setup_tasks
  for each row execute function callingagex.set_updated_at();

-- ---------------------------------------------------------------------------------- provider
create table callingagex.provider_accounts (
  id                     uuid primary key default gen_random_uuid(),
  provider_code          text not null check (provider_code in ('humanawaaz')),
  label                  text not null,
  credential_env_var     text not null,
  cost_per_minute_paise  integer not null check (cost_per_minute_paise >= 0),
  pool_floor_minutes     integer not null default 500 check (pool_floor_minutes >= 0),
  is_default             boolean not null default false,
  status                 text not null default 'active' check (status in ('active', 'disabled')),
  created_at             timestamptz not null default now()
);
create unique index provider_accounts_one_default on callingagex.provider_accounts (is_default) where is_default;
insert into callingagex.provider_accounts (provider_code, label, credential_env_var, cost_per_minute_paise, is_default)
values ('humanawaaz', 'HumanAwaaz (primary)', 'HUMANAWAAZ_API_KEY', 250, true);

create table callingagex.provider_agents (
  id                  uuid primary key default gen_random_uuid(),
  provider_account_id uuid not null references callingagex.provider_accounts (id),
  external_agent_id   text not null check (char_length(external_agent_id) between 1 and 200),
  org_id              uuid references callingagex.organizations (id),
  agent_id            uuid references callingagex.agents (id),
  name                text,
  state               text,
  language            text,
  gender              text,
  phone_number        text,
  verified_at         timestamptz,
  last_synced_at      timestamptz,
  missing_since       timestamptz,
  linked_by           uuid,
  linked_at           timestamptz,
  unlinked_by         uuid,
  unlinked_at         timestamptz,
  created_at          timestamptz not null default now(),
  unique (provider_account_id, external_agent_id),
  constraint provider_agents_link_consistent check ((agent_id is null) = (org_id is null))
);
-- One active provider agent per Calling Agex agent.
create unique index provider_agents_one_per_agent
  on callingagex.provider_agents (agent_id) where agent_id is not null and unlinked_at is null;

create table callingagex.provider_pool_entries (
  id                  uuid primary key default gen_random_uuid(),
  provider_account_id uuid not null references callingagex.provider_accounts (id),
  balance_minutes     integer not null check (balance_minutes >= 0),
  note                text check (char_length(note) <= 500),
  recorded_by         uuid not null,
  recorded_at         timestamptz not null default now()
);

create table callingagex.provider_api_log (
  id                  bigint generated always as identity primary key,
  provider_account_id uuid,
  method              text not null,
  path_template       text not null,
  status_code         integer,
  duration_ms         integer,
  error_code          text,
  numbers_count       integer,
  ref_type            text,
  ref_id              text,
  created_at          timestamptz not null default now()
);
create index provider_api_log_created_idx on callingagex.provider_api_log (created_at);

create table callingagex.platform_flags (
  id                     smallint primary key default 1 check (id = 1),
  dispatch_paused        boolean not null default false,
  dispatch_paused_reason text,
  dispatch_paused_at     timestamptz,
  dispatch_paused_by     uuid,
  maintenance_banner     text check (char_length(maintenance_banner) <= 300)
);
insert into callingagex.platform_flags (id) values (1) on conflict do nothing;

-- ---------------------------------------------------------------------------------- test calls
create table callingagex.test_calls (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references callingagex.organizations (id),
  agent_id          uuid not null references callingagex.agents (id),
  provider_agent_id uuid not null references callingagex.provider_agents (id),
  to_number         text not null check (to_number ~ '^\+[1-9][0-9]{6,14}$'),
  recipient_name    text check (char_length(recipient_name) <= 80),
  hold_id           uuid references callingagex.credit_holds (id),
  requested_by      uuid not null,
  is_staff_test     boolean not null default false,
  status            text not null default 'requested'
                      check (status in ('requested', 'sent', 'completed', 'no_result', 'failed')),
  error_code        text,
  sent_at           timestamptz,
  check_until       timestamptz,
  provider_call_id  text unique,
  call_status       text check (call_status in ('answered', 'no_answer', 'busy', 'failed')),
  duration_seconds  integer check (duration_seconds >= 0),
  billed_minutes    integer not null default 0 check (billed_minutes >= 0),
  transcript        text,
  summary           text,
  completed_at      timestamptz,
  created_at        timestamptz not null default now()
);
create index test_calls_org_idx on callingagex.test_calls (org_id, created_at desc);
create index test_calls_open_idx on callingagex.test_calls (status) where status in ('requested', 'sent');
-- Only one test call at a time per agent.
create unique index test_calls_one_active_per_agent
  on callingagex.test_calls (agent_id) where status in ('requested', 'sent');

-- ---------------------------------------------------------------------------------- RLS
alter table callingagex.agent_templates enable row level security;
alter table callingagex.agents enable row level security;
alter table callingagex.agent_versions enable row level security;
alter table callingagex.agent_setup_tasks enable row level security;
alter table callingagex.provider_accounts enable row level security;
alter table callingagex.provider_agents enable row level security;
alter table callingagex.provider_pool_entries enable row level security;
alter table callingagex.provider_api_log enable row level security;
alter table callingagex.platform_flags enable row level security;
alter table callingagex.test_calls enable row level security;

-- Customers read through RLS; all agent changes go through API routes that check permissions.
grant select on callingagex.agent_templates to callingagex_user;
grant select on callingagex.agents to callingagex_user;
grant select on callingagex.agent_versions to callingagex_user;
grant select on callingagex.test_calls to callingagex_user;
-- Column-level: never the provider's identifiers.
grant select (id, org_id, agent_id, state, language, gender, phone_number, last_synced_at, unlinked_at)
  on callingagex.provider_agents to callingagex_user;

create policy agent_templates_select on callingagex.agent_templates
  for select to callingagex_user using (is_active);
create policy agents_select on callingagex.agents
  for select to callingagex_user using (callingagex.has_org_role(org_id, 'viewer'));
create policy agent_versions_select on callingagex.agent_versions
  for select to callingagex_user using (callingagex.has_org_role(org_id, 'viewer'));
create policy provider_agents_select on callingagex.provider_agents
  for select to callingagex_user
  using (org_id is not null and unlinked_at is null and callingagex.has_org_role(org_id, 'viewer'));
create policy test_calls_select on callingagex.test_calls
  for select to callingagex_user using (callingagex.has_org_role(org_id, 'manager'));

-- ---------------------------------------------------------------------------------- templates (seed)
insert into callingagex.agent_templates (use_case, language, name, description, sort_order, config) values
('lead_qualification', 'hinglish', 'Lead qualification', 'Call new enquiries, check interest and budget, book a visit or demo.', 1,
 '{"use_case":"lead_qualification","language":"hinglish","voice_gender":"female",
   "greeting":"Namaste! Main {company} ki taraf se baat kar rahi hoon. Aapne humse enquiry ki thi, kya abhi 2 minute baat kar sakte hain?",
   "instructions":"Be polite and brief. Confirm the enquiry, ask the qualifying questions one at a time, and if the person is interested offer to book a visit or demo. Do not pressure. If they are busy, ask for a better time.",
   "goals":["Confirm interest","Capture budget and timeline","Book a visit or demo"],
   "questions_to_ask":[{"question":"What is your approximate budget?","field_key":"budget","type":"text"},
                       {"question":"When are you planning to buy?","field_key":"timeline","type":"text"}],
   "closing_line":"Dhanyavaad! Hamari team aapse jaldi sampark karegi.",
   "opt_out_line":"Bilkul, hum aapko dobara call nahi karenge. Dhanyavaad!"}'),
('appointment_reminder', 'english', 'Appointment reminder', 'Remind customers of an upcoming appointment and confirm attendance.', 2,
 '{"use_case":"appointment_reminder","language":"english","voice_gender":"female",
   "greeting":"Hello! This is a reminder call from {company} about your upcoming appointment.",
   "instructions":"Remind the person of their appointment, confirm whether they will attend, and offer to reschedule if needed. Keep the call under one minute.",
   "goals":["Confirm attendance","Reschedule if needed"],
   "questions_to_ask":[{"question":"Will you be able to attend?","field_key":"will_attend","type":"yes_no"}],
   "closing_line":"Thank you, see you soon!",
   "opt_out_line":"Understood, we will not call you about this again. Thank you."}'),
('payment_reminder', 'hindi', 'Payment reminder', 'Politely remind customers about a pending payment and note when they will pay.', 3,
 '{"use_case":"payment_reminder","language":"hindi","voice_gender":"male",
   "greeting":"Namaskar! Main {company} se baat kar raha hoon, aapke pending payment ke baare mein.",
   "instructions":"Be respectful and never threatening. Remind the person about the pending payment, ask when they can pay, and share how to pay if they ask. Do not discuss amounts with anyone other than the account holder.",
   "goals":["Get a promised payment date"],
   "questions_to_ask":[{"question":"Aap payment kab tak kar payenge?","field_key":"promised_date","type":"date"}],
   "closing_line":"Dhanyavaad, aapka din shubh ho.",
   "opt_out_line":"Theek hai, hum aapko dobara call nahi karenge."}'),
('feedback_survey', 'english', 'Feedback survey', 'Collect a quick rating and feedback after a purchase or visit.', 4,
 '{"use_case":"feedback_survey","language":"english","voice_gender":"female",
   "greeting":"Hi! I am calling from {company} to ask about your recent experience. It will take less than a minute.",
   "instructions":"Ask for a rating from 1 to 5 and one thing we could improve. Thank them warmly whatever the answer.",
   "goals":["Get a 1–5 rating","Collect one improvement suggestion"],
   "questions_to_ask":[{"question":"On a scale of 1 to 5, how was your experience?","field_key":"rating","type":"number"},
                       {"question":"What is one thing we could do better?","field_key":"improvement","type":"text"}],
   "closing_line":"Thank you so much for your time!",
   "opt_out_line":"No problem, we will not call you again. Thank you."}');
