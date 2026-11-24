-- 0009 — public API v1: API keys, idempotency, outbound webhooks. Additive only.

-- ---------------------------------------------------------------------------------- API access
-- Staff can switch API access on for an organization; a plan with features.api_access also grants it.
create table callingagex.org_entitlements (
  org_id     uuid primary key references callingagex.organizations (id),
  api_access boolean not null default false,
  updated_by uuid,
  updated_at timestamptz not null default now()
);

create or replace function callingagex.org_api_access(p_org uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((select api_access from callingagex.org_entitlements where org_id = p_org), false)
      or exists (
        select 1 from callingagex.purchases p join callingagex.plans pl on pl.id = p.plan_id
        where p.org_id = p_org and p.status = 'confirmed'
          and coalesce((pl.features ->> 'api_access')::boolean, false));
$$;

-- ---------------------------------------------------------------------------------- API keys
-- Only a SHA-256 hash of the key is stored; the full key is shown once at creation.
create table callingagex.api_keys (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references callingagex.organizations (id),
  name         text not null check (char_length(name) between 1 and 80),
  prefix       text not null unique check (char_length(prefix) between 8 and 24),
  key_hash     text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  scopes       text[] not null check (scopes <@ array['read', 'campaigns:write']::text[] and cardinality(scopes) > 0),
  created_by   uuid not null,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  last_used_ip inet,
  expires_at   timestamptz,
  revoked_at   timestamptz,
  revoked_by   uuid
);
create index api_keys_org_idx on callingagex.api_keys (org_id, created_at desc);

-- Replays the stored response when a POST is retried with the same Idempotency-Key (24 h).
create table callingagex.api_idempotency (
  api_key_id   uuid not null references callingagex.api_keys (id),
  idem_key     text not null check (char_length(idem_key) between 1 and 200),
  request_hash text not null,
  status_code  smallint not null,
  response     jsonb not null,
  created_at   timestamptz not null default now(),
  primary key (api_key_id, idem_key)
);
create index api_idempotency_created_idx on callingagex.api_idempotency (created_at);

-- ---------------------------------------------------------------------------------- webhooks
create table callingagex.webhook_endpoints (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references callingagex.organizations (id),
  url           text not null check (url ~ '^https?://' and char_length(url) <= 500),
  description   text check (char_length(description) <= 200),
  -- HMAC signing secret. Shown to the customer once; staff-only table (no customer grants).
  secret        text not null check (char_length(secret) between 20 and 200),
  events        text[] not null check (
                  events <@ array['call.completed', 'campaign.completed', 'balance.low']::text[]
                  and cardinality(events) > 0),
  is_active     boolean not null default true,
  created_by    uuid not null,
  created_at    timestamptz not null default now(),
  deleted_at    timestamptz
);
create index webhook_endpoints_org_idx on callingagex.webhook_endpoints (org_id) where deleted_at is null;

create table callingagex.webhook_deliveries (
  id              uuid primary key default gen_random_uuid(),
  endpoint_id     uuid not null references callingagex.webhook_endpoints (id),
  org_id          uuid not null references callingagex.organizations (id),
  event_id        uuid not null,
  event_type      text not null check (char_length(event_type) <= 60),
  payload         jsonb not null,
  status          text not null default 'pending' check (status in ('pending', 'succeeded', 'failed')),
  attempts        smallint not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_status     smallint,
  last_error      text check (char_length(last_error) <= 500),
  created_at      timestamptz not null default now(),
  delivered_at    timestamptz,
  unique (endpoint_id, event_id)
);
create index webhook_deliveries_due_idx on callingagex.webhook_deliveries (next_attempt_at)
  where status = 'pending';
create index webhook_deliveries_endpoint_idx on callingagex.webhook_deliveries (endpoint_id, created_at desc);

/**
 * Queues one event for every active endpoint of the organization subscribed to it.
 * The payload contains only Calling Agex identifiers and fields.
 */
create or replace function callingagex.emit_webhook(p_org uuid, p_type text, p_data jsonb, p_endpoint uuid default null)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_event uuid := gen_random_uuid();
  v_n integer;
begin
  insert into callingagex.webhook_deliveries (endpoint_id, org_id, event_id, event_type, payload)
  select e.id, p_org, v_event, p_type,
         jsonb_build_object('id', v_event, 'type', p_type, 'created_at', now(), 'data', p_data)
  from callingagex.webhook_endpoints e
  where e.org_id = p_org and e.deleted_at is null and e.is_active
    and (p_endpoint is null or e.id = p_endpoint)
    and (p_type = 'ping' or p_type = any(e.events));
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- call.completed: once per call, when its billing is decided (internal staff calls excluded).
create or replace function callingagex.calls_webhook_trigger()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.billing_state in ('pending', 'internal') then return null; end if;
  if tg_op = 'UPDATE' and old.billing_state <> 'pending' then return null; end if;
  perform callingagex.emit_webhook(new.org_id, 'call.completed', jsonb_build_object(
    'call_id', new.id, 'campaign_id', new.campaign_id, 'agent_id', new.agent_id,
    'to', new.to_number, 'status', new.status, 'duration_seconds', new.duration_seconds,
    'billed_minutes', new.billed_minutes, 'started_at', new.provider_created_at,
    'summary', new.summary));
  return null;
end;
$$;
create trigger calls_webhook_after_write
  after insert or update of billing_state on callingagex.calls
  for each row execute function callingagex.calls_webhook_trigger();

-- campaign.completed: when a campaign finishes or is stopped.
create or replace function callingagex.campaigns_webhook_trigger()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status in ('completed', 'stopped', 'failed') and old.status is distinct from new.status then
    perform callingagex.emit_webhook(new.org_id, 'campaign.completed', jsonb_build_object(
      'campaign_id', new.id, 'name', new.name, 'status', new.status,
      'stop_reason', new.stop_reason, 'completed_at', coalesce(new.completed_at, now()),
      'recipients', (select count(*) from callingagex.campaign_recipients r where r.campaign_id = new.id),
      'answered', (select count(*) from callingagex.calls c where c.campaign_id = new.id and c.status = 'answered'),
      'billed_minutes', (select coalesce(sum(billed_minutes), 0) from callingagex.calls c where c.campaign_id = new.id)));
  end if;
  return null;
end;
$$;
create trigger campaigns_webhook_after_update
  after update of status on callingagex.campaigns
  for each row execute function callingagex.campaigns_webhook_trigger();

-- ---------------------------------------------------------------------------------- RLS
-- All of these are reached only through the API's service connection, after permission checks.
alter table callingagex.org_entitlements enable row level security;
alter table callingagex.api_keys enable row level security;
alter table callingagex.api_idempotency enable row level security;
alter table callingagex.webhook_endpoints enable row level security;
alter table callingagex.webhook_deliveries enable row level security;
