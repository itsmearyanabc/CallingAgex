-- 0002 — identity & tenancy: organizations, members, invitations, settings, staff, audit log.
-- Runs as callingagex_app. Customer requests run as callingagex_user under the RLS policies below.
-- No foreign keys to auth.users: the app role has no access to the auth schema (isolation);
-- user ids come from verified Supabase JWTs.

-- ---------------------------------------------------------------------------------- types
create type callingagex.org_type as enum ('direct', 'reseller', 'reseller_client');
create type callingagex.org_status as enum ('active', 'suspended', 'closed');
-- Declared lowest → highest, so roles compare with >= (e.g. role >= 'manager').
create type callingagex.org_role as enum ('viewer', 'member', 'manager', 'admin', 'owner');
create type callingagex.staff_role as enum ('support', 'finance', 'admin', 'super_admin');
create type callingagex.actor_type as enum ('customer', 'staff', 'system');

-- The user id of the current request, set by the API with set_config(..., true).
create or replace function callingagex.current_user_id()
returns uuid
language sql
stable
set search_path = ''
as $$
  select nullif(current_setting('callingagex.user_id', true), '')::uuid
$$;

-- ---------------------------------------------------------------------------------- tables
create table callingagex.organizations (
  id               uuid primary key default gen_random_uuid(),
  type             callingagex.org_type not null default 'direct',
  parent_org_id    uuid references callingagex.organizations (id),
  name             text not null check (char_length(name) between 2 and 120),
  slug             extensions.citext not null unique check (slug ~ '^[a-z0-9-]{3,40}$'),
  status           callingagex.org_status not null default 'active',
  industry         text check (char_length(industry) <= 80),
  state_code       char(2) check (state_code ~ '^[0-9]{2}$'),
  gstin            text check (gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  billing_name     text check (char_length(billing_name) <= 200),
  billing_address  jsonb,
  timezone         text not null default 'Asia/Kolkata',
  suspended_reason text,
  created_by       uuid not null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint organizations_parent_matches_type
    check ((type = 'reseller_client') = (parent_org_id is not null))
);
create index organizations_parent_idx on callingagex.organizations (parent_org_id);
create index organizations_status_idx on callingagex.organizations (status);
create index organizations_created_by_idx on callingagex.organizations (created_by);
create index organizations_name_trgm_idx
  on callingagex.organizations using gin (name extensions.gin_trgm_ops);

create table callingagex.profiles (
  id           uuid primary key,
  email        extensions.citext not null,
  full_name    text check (char_length(full_name) <= 120),
  phone        text check (phone ~ '^\+[1-9][0-9]{6,14}$'),
  last_seen_at timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index profiles_email_idx on callingagex.profiles (email);

create table callingagex.org_members (
  org_id     uuid not null references callingagex.organizations (id) on delete cascade,
  user_id    uuid not null,
  role       callingagex.org_role not null,
  invited_by uuid,
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index org_members_user_idx on callingagex.org_members (user_id);

create table callingagex.invitations (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references callingagex.organizations (id) on delete cascade,
  email       extensions.citext not null,
  role        callingagex.org_role not null check (role <> 'owner'),
  token_hash  bytea not null unique,
  invited_by  uuid not null,
  expires_at  timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz,
  accepted_by uuid,
  revoked_at  timestamptz,
  created_at  timestamptz not null default now()
);
create unique index invitations_open_unique
  on callingagex.invitations (org_id, email)
  where accepted_at is null and revoked_at is null;

create table callingagex.org_settings (
  org_id                    uuid primary key references callingagex.organizations (id) on delete cascade,
  calling_window_start      time not null default '10:00',
  calling_window_end        time not null default '19:00',
  low_balance_minutes       integer not null default 50 check (low_balance_minutes >= 0),
  transcript_retention_days integer not null default 180
    check (transcript_retention_days between 30 and 1095),
  transcript_min_role       callingagex.org_role not null default 'member',
  require_mfa               boolean not null default false,
  notify_emails             extensions.citext[] not null default '{}',
  updated_at                timestamptz not null default now(),
  constraint org_settings_window_order check (calling_window_start < calling_window_end)
);

create table callingagex.platform_staff (
  user_id       uuid primary key,
  role          callingagex.staff_role not null,
  is_active     boolean not null default true,
  created_by    uuid,
  last_login_at timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table callingagex.platform_settings (
  id                  smallint primary key default 1 check (id = 1),
  company_legal_name  text,
  company_gstin       text,
  company_state_code  char(2),
  company_address     jsonb,
  bank_details        jsonb,
  receipt_prefix      text not null default 'AGX',
  support_email       extensions.citext,
  default_rate_paise  integer not null default 500 check (default_rate_paise > 0),
  gst_rate_bp         integer not null default 1800 check (gst_rate_bp between 0 and 10000),
  max_orgs_per_user   integer not null default 3 check (max_orgs_per_user between 1 and 100),
  updated_by          uuid,
  updated_at          timestamptz not null default now()
);
insert into callingagex.platform_settings (id) values (1) on conflict do nothing;

create table callingagex.audit_logs (
  id            bigint generated always as identity primary key,
  occurred_at   timestamptz not null default now(),
  actor_type    callingagex.actor_type not null,
  actor_user_id uuid,
  org_id        uuid,
  action        text not null check (char_length(action) <= 100),
  target_type   text,
  target_id     text,
  reason        text check (char_length(reason) <= 1000),
  before        jsonb,
  after         jsonb,
  ip            inet,
  user_agent    text check (char_length(user_agent) <= 300),
  request_id    text
);
create index audit_logs_org_idx on callingagex.audit_logs (org_id, occurred_at desc);
create index audit_logs_actor_idx on callingagex.audit_logs (actor_user_id, occurred_at desc);
create index audit_logs_action_idx on callingagex.audit_logs (action);

-- ---------------------------------------------------------------------------------- triggers
create trigger organizations_updated_at before update on callingagex.organizations
  for each row execute function callingagex.set_updated_at();
create trigger profiles_updated_at before update on callingagex.profiles
  for each row execute function callingagex.set_updated_at();
create trigger org_settings_updated_at before update on callingagex.org_settings
  for each row execute function callingagex.set_updated_at();
create trigger platform_staff_updated_at before update on callingagex.platform_staff
  for each row execute function callingagex.set_updated_at();
create trigger platform_settings_updated_at before update on callingagex.platform_settings
  for each row execute function callingagex.set_updated_at();

-- Audit log is append-only.
create or replace function callingagex.audit_logs_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'audit_logs is append-only';
end;
$$;
create trigger audit_logs_no_update before update or delete on callingagex.audit_logs
  for each row execute function callingagex.audit_logs_immutable();
create trigger audit_logs_no_truncate before truncate on callingagex.audit_logs
  for each statement execute function callingagex.audit_logs_immutable();

-- Every organization keeps at least one owner.
create or replace function callingagex.keep_one_owner()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.role = 'owner'
     and (tg_op = 'DELETE' or new.role <> 'owner')
     and exists (select 1 from callingagex.organizations o where o.id = old.org_id)
     and not exists (
       select 1 from callingagex.org_members m
       where m.org_id = old.org_id and m.role = 'owner' and m.user_id <> old.user_id
     ) then
    raise exception 'an organization must keep at least one owner'
      using errcode = 'P0001', hint = 'last_owner';
  end if;
  return coalesce(new, old);
end;
$$;
create trigger org_members_keep_one_owner before update or delete on callingagex.org_members
  for each row execute function callingagex.keep_one_owner();

-- ---------------------------------------------------------------------------------- RLS helpers
-- SECURITY DEFINER (owned by callingagex_app, the table owner) so policies can check
-- membership without recursing into org_members' own policy.
create or replace function callingagex.has_org_role(p_org uuid, p_min callingagex.org_role)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from callingagex.org_members m
    where m.org_id = p_org
      and m.user_id = callingagex.current_user_id()
      and m.role >= p_min
  )
  or exists (
    -- Phase 2: an admin of a reseller can act on its client organizations.
    select 1
    from callingagex.organizations o
    join callingagex.org_members m on m.org_id = o.parent_org_id
    where o.id = p_org
      and m.user_id = callingagex.current_user_id()
      and m.role >= 'admin'::callingagex.org_role
  )
$$;

create or replace function callingagex.shares_org_with(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from callingagex.org_members mine
    join callingagex.org_members theirs on theirs.org_id = mine.org_id
    where mine.user_id = callingagex.current_user_id() and theirs.user_id = p_user
  )
$$;

grant execute on function callingagex.current_user_id() to callingagex_user;
grant execute on function callingagex.has_org_role(uuid, callingagex.org_role) to callingagex_user;
grant execute on function callingagex.shares_org_with(uuid) to callingagex_user;

-- ---------------------------------------------------------------------------------- RLS
alter table callingagex.organizations enable row level security;
alter table callingagex.profiles enable row level security;
alter table callingagex.org_members enable row level security;
alter table callingagex.invitations enable row level security;
alter table callingagex.org_settings enable row level security;
alter table callingagex.platform_staff enable row level security;
alter table callingagex.platform_settings enable row level security;
alter table callingagex.audit_logs enable row level security;

grant select, update on callingagex.organizations to callingagex_user;
grant select, insert, update on callingagex.profiles to callingagex_user;
grant select, update, delete on callingagex.org_members to callingagex_user;
grant select, insert, update on callingagex.invitations to callingagex_user;
grant select, update on callingagex.org_settings to callingagex_user;
grant select, insert on callingagex.audit_logs to callingagex_user;
-- platform_staff / platform_settings: no grants — staff-only, via the admin API.

create policy organizations_select on callingagex.organizations
  for select to callingagex_user using (callingagex.has_org_role(id, 'viewer'));
create policy organizations_update on callingagex.organizations
  for update to callingagex_user
  using (callingagex.has_org_role(id, 'admin'))
  with check (callingagex.has_org_role(id, 'admin'));

create policy profiles_select on callingagex.profiles
  for select to callingagex_user
  using (id = callingagex.current_user_id() or callingagex.shares_org_with(id));
create policy profiles_insert on callingagex.profiles
  for insert to callingagex_user with check (id = callingagex.current_user_id());
create policy profiles_update on callingagex.profiles
  for update to callingagex_user
  using (id = callingagex.current_user_id())
  with check (id = callingagex.current_user_id());

create policy org_members_select on callingagex.org_members
  for select to callingagex_user using (callingagex.has_org_role(org_id, 'viewer'));
create policy org_members_update on callingagex.org_members
  for update to callingagex_user
  using (callingagex.has_org_role(org_id, 'admin'))
  with check (callingagex.has_org_role(org_id, 'admin'));
create policy org_members_delete on callingagex.org_members
  for delete to callingagex_user
  using (callingagex.has_org_role(org_id, 'admin') or user_id = callingagex.current_user_id());

create policy invitations_select on callingagex.invitations
  for select to callingagex_user using (callingagex.has_org_role(org_id, 'admin'));
create policy invitations_insert on callingagex.invitations
  for insert to callingagex_user with check (callingagex.has_org_role(org_id, 'admin'));
create policy invitations_update on callingagex.invitations
  for update to callingagex_user
  using (callingagex.has_org_role(org_id, 'admin'))
  with check (callingagex.has_org_role(org_id, 'admin'));

create policy org_settings_select on callingagex.org_settings
  for select to callingagex_user using (callingagex.has_org_role(org_id, 'viewer'));
create policy org_settings_update on callingagex.org_settings
  for update to callingagex_user
  using (callingagex.has_org_role(org_id, 'admin'))
  with check (callingagex.has_org_role(org_id, 'admin'));

create policy audit_logs_select on callingagex.audit_logs
  for select to callingagex_user using (callingagex.has_org_role(org_id, 'admin'));
create policy audit_logs_insert on callingagex.audit_logs
  for insert to callingagex_user
  with check (
    actor_type = 'customer'
    and actor_user_id = callingagex.current_user_id()
    and (org_id is null or callingagex.has_org_role(org_id, 'viewer'))
  );
