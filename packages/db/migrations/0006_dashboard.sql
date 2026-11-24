-- 0006 — dashboard & analytics rollup, in-app notifications, support requests.

-- ---------------------------------------------------------------------------------- call stats rollup
-- One row per organization × agent × campaign × hour (India time). Kept exact by a trigger that
-- recomputes the affected hour from the calls table whenever a call is stored or changes.
create table callingagex.call_stats_hourly (
  org_id         uuid not null references callingagex.organizations (id),
  agent_key      uuid not null,
  campaign_key   uuid not null,
  hour_ist       timestamp not null,
  attempted      integer not null default 0,
  answered       integer not null default 0,
  no_answer      integer not null default 0,
  busy           integer not null default 0,
  failed         integer not null default 0,
  talk_seconds   bigint not null default 0,
  billed_minutes bigint not null default 0,
  primary key (org_id, hour_ist, agent_key, campaign_key)
);

create or replace function callingagex.refresh_call_stats(
  p_org uuid, p_agent uuid, p_campaign uuid, p_hour timestamp
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_agent uuid := coalesce(p_agent, '00000000-0000-0000-0000-000000000000'::uuid);
  v_campaign uuid := coalesce(p_campaign, '00000000-0000-0000-0000-000000000000'::uuid);
begin
  delete from callingagex.call_stats_hourly
   where org_id = p_org and hour_ist = p_hour and agent_key = v_agent and campaign_key = v_campaign;
  insert into callingagex.call_stats_hourly
    (org_id, agent_key, campaign_key, hour_ist, attempted, answered, no_answer, busy, failed, talk_seconds, billed_minutes)
  select p_org, v_agent, v_campaign, p_hour,
         count(*), count(*) filter (where status = 'answered'), count(*) filter (where status = 'no_answer'),
         count(*) filter (where status = 'busy'), count(*) filter (where status = 'failed'),
         coalesce(sum(duration_seconds) filter (where status = 'answered'), 0),
         coalesce(sum(billed_minutes), 0)
  from callingagex.calls
  where org_id = p_org
    and coalesce(agent_id, '00000000-0000-0000-0000-000000000000'::uuid) = v_agent
    and coalesce(campaign_id, '00000000-0000-0000-0000-000000000000'::uuid) = v_campaign
    and provider_created_at >= (p_hour at time zone 'Asia/Kolkata')
    and provider_created_at < ((p_hour + interval '1 hour') at time zone 'Asia/Kolkata')
  having count(*) > 0;
end;
$$;

create or replace function callingagex.calls_stats_trigger()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform callingagex.refresh_call_stats(
    new.org_id, new.agent_id, new.campaign_id,
    date_trunc('hour', new.provider_created_at at time zone 'Asia/Kolkata'));
  return null;
end;
$$;
create trigger calls_stats_after_write
  after insert or update of status, duration_seconds, billed_minutes on callingagex.calls
  for each row execute function callingagex.calls_stats_trigger();

-- Backfill from any calls already stored.
select callingagex.refresh_call_stats(org_id, agent_id, campaign_id, hour)
from (select distinct org_id, agent_id, campaign_id,
             date_trunc('hour', provider_created_at at time zone 'Asia/Kolkata') as hour
      from callingagex.calls) c;

-- ---------------------------------------------------------------------------------- notifications
create table callingagex.notifications (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references callingagex.organizations (id),
  user_id    uuid,
  min_role   callingagex.org_role not null default 'viewer',
  type       text not null check (char_length(type) <= 60),
  title      text not null check (char_length(title) <= 200),
  body       text check (char_length(body) <= 1000),
  link       text check (char_length(link) <= 300),
  severity   text not null default 'info' check (severity in ('info', 'success', 'warning', 'critical')),
  created_at timestamptz not null default now()
);
create index notifications_org_idx on callingagex.notifications (org_id, created_at desc);

create table callingagex.notification_reads (
  notification_id uuid not null references callingagex.notifications (id) on delete cascade,
  user_id         uuid not null,
  read_at         timestamptz not null default now(),
  primary key (notification_id, user_id)
);

alter table callingagex.wallets add column low_balance_notified_at timestamptz;

-- ---------------------------------------------------------------------------------- support
create table callingagex.support_requests (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid references callingagex.organizations (id),
  user_id     uuid not null,
  email       extensions.citext not null,
  subject     text not null check (char_length(subject) between 3 and 150),
  message     text not null check (char_length(message) between 5 and 5000),
  page_url    text check (char_length(page_url) <= 300),
  status      text not null default 'open' check (status in ('open', 'waiting', 'closed')),
  assignee    uuid,
  staff_notes text check (char_length(staff_notes) <= 5000),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index support_requests_status_idx on callingagex.support_requests (status, created_at desc);
create trigger support_requests_updated_at before update on callingagex.support_requests
  for each row execute function callingagex.set_updated_at();

-- ---------------------------------------------------------------------------------- RLS
alter table callingagex.call_stats_hourly enable row level security;
alter table callingagex.notifications enable row level security;
alter table callingagex.notification_reads enable row level security;
alter table callingagex.support_requests enable row level security;

grant select on callingagex.call_stats_hourly to callingagex_user;
grant select on callingagex.notifications to callingagex_user;
grant select, insert on callingagex.notification_reads to callingagex_user;
grant select (id, org_id, subject, message, status, created_at, updated_at) on callingagex.support_requests to callingagex_user;
grant insert on callingagex.support_requests to callingagex_user;

create policy call_stats_select on callingagex.call_stats_hourly
  for select to callingagex_user using (callingagex.has_org_role(org_id, 'viewer'));
create policy notifications_select on callingagex.notifications
  for select to callingagex_user
  using (callingagex.has_org_role(org_id, min_role)
         and (user_id is null or user_id = callingagex.current_user_id()));
create policy notification_reads_select on callingagex.notification_reads
  for select to callingagex_user using (user_id = callingagex.current_user_id());
create policy notification_reads_insert on callingagex.notification_reads
  for insert to callingagex_user with check (user_id = callingagex.current_user_id());
create policy support_requests_select on callingagex.support_requests
  for select to callingagex_user using (user_id = callingagex.current_user_id());
create policy support_requests_insert on callingagex.support_requests
  for insert to callingagex_user
  with check (user_id = callingagex.current_user_id()
              and (org_id is null or callingagex.has_org_role(org_id, 'viewer')));
