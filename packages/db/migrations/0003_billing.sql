-- 0003 — prepaid minutes: plans, wallet, minute lots, immutable ledger, holds, offline purchases.
--
-- Money is integer paise, time is integer minutes. Minutes never expire.
-- Wallet invariants (checked by tests and nightly by the worker):
--   I1  wallets.available_minutes = Σ ledger.available_delta ; wallets.held_minutes = Σ ledger.held_delta
--   I2  Σ minute_lots.minutes_remaining = available_minutes + held_minutes + deficit_minutes
--   I3  wallets.held_minutes = Σ active credit_holds.minutes_remaining
-- All balance-changing functions lock the wallet row first (then lots, then holds) — one lock order,
-- so concurrent operations serialize per organization and can never deadlock or overspend.

alter table callingagex.platform_settings
  add column require_two_person_purchase boolean not null default false;

-- ---------------------------------------------------------------------------------- plans
create table callingagex.plans (
  id             uuid primary key default gen_random_uuid(),
  code           extensions.citext not null unique check (code ~ '^[a-z0-9-]{2,40}$'),
  name           text not null check (char_length(name) between 2 and 80),
  description    text check (char_length(description) <= 500),
  minutes        integer not null check (minutes > 0 and minutes <= 10000000),
  rate_paise     integer not null check (rate_paise > 0 and rate_paise <= 100000),
  gst_rate_bp    integer not null default 1800 check (gst_rate_bp between 0 and 10000),
  subtotal_paise bigint generated always as (minutes::bigint * rate_paise) stored,
  features       jsonb not null default '{}'::jsonb,
  visibility     text not null default 'public' check (visibility in ('public', 'hidden', 'reseller')),
  is_active      boolean not null default true,
  sort_order     integer not null default 0,
  badge          text check (char_length(badge) <= 30),
  created_by     uuid,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create trigger plans_updated_at before update on callingagex.plans
  for each row execute function callingagex.set_updated_at();

-- GST in paise, rounded half-up. Used by checks and functions so the math lives in one place.
create or replace function callingagex.gst_paise(p_subtotal bigint, p_bp integer)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select (p_subtotal * p_bp + 5000) / 10000
$$;

-- ---------------------------------------------------------------------------------- wallet
create table callingagex.wallets (
  org_id                    uuid primary key references callingagex.organizations (id),
  available_minutes         integer not null default 0,
  held_minutes              integer not null default 0 check (held_minutes >= 0),
  deficit_minutes           integer not null default 0 check (deficit_minutes >= 0),
  lifetime_credited_minutes bigint not null default 0,
  lifetime_used_minutes     bigint not null default 0,
  updated_at                timestamptz not null default now()
);

-- Every organization gets a wallet automatically.
create or replace function callingagex.create_wallet()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  insert into callingagex.wallets (org_id) values (new.id) on conflict do nothing;
  return new;
end;
$$;
create trigger organizations_create_wallet after insert on callingagex.organizations
  for each row execute function callingagex.create_wallet();
insert into callingagex.wallets (org_id) select id from callingagex.organizations on conflict do nothing;

create table callingagex.minute_lots (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references callingagex.organizations (id),
  source            text not null check (source in ('purchase', 'grant', 'adjustment', 'transfer')),
  minutes_total     integer not null check (minutes_total > 0),
  minutes_remaining integer not null check (minutes_remaining >= 0),
  rate_paise        integer not null check (rate_paise >= 0),
  purchase_id       uuid,
  created_at        timestamptz not null default now(),
  constraint minute_lots_remaining_le_total check (minutes_remaining <= minutes_total)
);
create index minute_lots_fifo_idx on callingagex.minute_lots (org_id, created_at, id)
  where minutes_remaining > 0;

-- ---------------------------------------------------------------------------------- purchases
create table callingagex.purchase_requests (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references callingagex.organizations (id),
  plan_id       uuid not null references callingagex.plans (id),
  quote         jsonb not null,
  note          text check (char_length(note) <= 500),
  status        text not null default 'open' check (status in ('open', 'fulfilled', 'cancelled')),
  requested_by  uuid not null,
  handled_by    uuid,
  handled_at    timestamptz,
  cancel_reason text check (char_length(cancel_reason) <= 500),
  created_at    timestamptz not null default now()
);
create index purchase_requests_org_idx on callingagex.purchase_requests (org_id, created_at desc);
create index purchase_requests_open_idx on callingagex.purchase_requests (created_at) where status = 'open';

create table callingagex.purchases (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references callingagex.organizations (id),
  purchase_request_id uuid references callingagex.purchase_requests (id),
  plan_id             uuid references callingagex.plans (id),
  plan_snapshot       jsonb,
  minutes             integer not null check (minutes > 0),
  rate_paise          integer not null check (rate_paise > 0),
  subtotal_paise      bigint not null,
  gst_rate_bp         integer not null check (gst_rate_bp between 0 and 10000),
  gst_paise           bigint not null,
  total_paise         bigint not null,
  gst_type            text check (gst_type in ('cgst_sgst', 'igst')),
  cgst_paise          bigint not null default 0,
  sgst_paise          bigint not null default 0,
  igst_paise          bigint not null default 0,
  buyer_snapshot      jsonb,
  seller_snapshot     jsonb,
  payment_method      text not null
    check (payment_method in ('bank_transfer', 'upi', 'cheque', 'cash', 'other', 'gateway')),
  payment_reference   text check (char_length(payment_reference) <= 100),
  paid_at             timestamptz,
  note                text check (char_length(note) <= 500),
  status              text not null default 'pending' check (status in ('pending', 'confirmed', 'void')),
  receipt_number      text unique,
  recorded_by         uuid not null,
  confirmed_by        uuid,
  confirmed_at        timestamptz,
  voided_by           uuid,
  voided_at           timestamptz,
  void_reason         text check (char_length(void_reason) <= 500),
  created_at          timestamptz not null default now(),
  -- The price math is enforced by the database, not just the API.
  constraint purchases_subtotal_math check (subtotal_paise = minutes::bigint * rate_paise),
  constraint purchases_gst_math check (gst_paise = callingagex.gst_paise(subtotal_paise, gst_rate_bp)),
  constraint purchases_total_math check (total_paise = subtotal_paise + gst_paise),
  constraint purchases_split_math check (
    status <> 'confirmed' or cgst_paise + sgst_paise + igst_paise = gst_paise
  )
);
create index purchases_org_idx on callingagex.purchases (org_id, created_at desc);
create index purchases_status_idx on callingagex.purchases (status, created_at desc);
-- One payment can't be recorded twice.
create unique index purchases_payment_reference_unique
  on callingagex.purchases (lower(payment_reference))
  where payment_reference is not null and status <> 'void';

create table callingagex.receipt_sequences (
  financial_year text primary key,
  last_number    integer not null default 0
);

-- ---------------------------------------------------------------------------------- holds & ledger
create table callingagex.credit_holds (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references callingagex.organizations (id),
  purpose           text not null check (purpose in ('test_call', 'campaign_chunk')),
  ref_id            uuid,
  minutes_held      integer not null check (minutes_held > 0),
  minutes_remaining integer not null check (minutes_remaining >= 0),
  status            text not null default 'active'
    check (status in ('active', 'settled', 'released', 'expired')),
  expires_at        timestamptz not null default now() + interval '24 hours',
  created_at        timestamptz not null default now(),
  closed_at         timestamptz
);
create index credit_holds_active_idx on callingagex.credit_holds (expires_at) where status = 'active';
create index credit_holds_org_idx on callingagex.credit_holds (org_id) where status = 'active';

create table callingagex.ledger_entries (
  id               bigint generated always as identity primary key,
  org_id           uuid not null references callingagex.organizations (id),
  entry_type       text not null check (entry_type in (
                     'purchase_credit', 'grant_credit', 'adjustment_credit', 'adjustment_debit',
                     'hold', 'hold_release', 'usage', 'deficit_recovery', 'purchase_void')),
  available_delta  integer not null default 0,
  held_delta       integer not null default 0,
  lot_id           uuid,
  hold_id          uuid,
  purchase_id      uuid,
  call_id          uuid,
  minutes          integer not null default 0,
  revenue_paise    bigint not null default 0,
  cost_paise       bigint not null default 0,
  available_after  integer not null,
  held_after       integer not null,
  deficit_after    integer not null,
  idempotency_key  text not null unique,
  actor_type       callingagex.actor_type not null default 'system',
  actor_user_id    uuid,
  reason           text check (char_length(reason) <= 1000),
  created_at       timestamptz not null default now()
);
create index ledger_entries_org_idx on callingagex.ledger_entries (org_id, id desc);
create index ledger_entries_purchase_idx on callingagex.ledger_entries (purchase_id) where purchase_id is not null;
create index ledger_entries_call_idx on callingagex.ledger_entries (call_id) where call_id is not null;
create index ledger_entries_created_idx on callingagex.ledger_entries (created_at);

create trigger ledger_entries_no_update before update or delete on callingagex.ledger_entries
  for each row execute function callingagex.audit_logs_immutable();
create trigger ledger_entries_no_truncate before truncate on callingagex.ledger_entries
  for each statement execute function callingagex.audit_logs_immutable();

-- One row per settled call, so a call can never be charged twice.
create table callingagex.usage_settlements (
  idempotency_key text primary key,
  org_id          uuid not null,
  call_id         uuid,
  minutes         integer not null check (minutes >= 0),
  created_at      timestamptz not null default now()
);

-- ---------------------------------------------------------------------------------- internals
-- Appends a ledger row and applies its deltas to the (already locked) wallet.
create or replace function callingagex._post(
  p_org uuid, p_type text, p_available integer, p_held integer, p_deficit integer,
  p_minutes integer, p_key text,
  p_lot uuid default null, p_hold uuid default null, p_purchase uuid default null,
  p_call uuid default null, p_revenue bigint default 0, p_cost bigint default 0,
  p_actor_type callingagex.actor_type default 'system', p_actor uuid default null,
  p_reason text default null
)
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  w callingagex.wallets;
  v_id bigint;
begin
  update callingagex.wallets
     set available_minutes = available_minutes + p_available,
         held_minutes = held_minutes + p_held,
         deficit_minutes = deficit_minutes + p_deficit,
         updated_at = now()
   where org_id = p_org
  returning * into w;
  insert into callingagex.ledger_entries (
    org_id, entry_type, available_delta, held_delta, lot_id, hold_id, purchase_id, call_id,
    minutes, revenue_paise, cost_paise, available_after, held_after, deficit_after,
    idempotency_key, actor_type, actor_user_id, reason)
  values (
    p_org, p_type, p_available, p_held, p_lot, p_hold, p_purchase, p_call,
    p_minutes, p_revenue, p_cost, w.available_minutes, w.held_minutes, w.deficit_minutes,
    p_key, p_actor_type, p_actor, p_reason)
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function callingagex._lock_wallet(p_org uuid)
returns callingagex.wallets
language plpgsql
set search_path = ''
as $$
declare
  w callingagex.wallets;
begin
  select * into w from callingagex.wallets where org_id = p_org for update;
  if not found then
    raise exception 'wallet not found' using errcode = 'P0002';
  end if;
  return w;
end;
$$;

-- ---------------------------------------------------------------------------------- credit
-- Adds a lot of minutes. Any earlier overrun (deficit) is paid off from the new lot first.
create or replace function callingagex.credit_minutes(
  p_org uuid, p_source text, p_minutes integer, p_rate_paise integer, p_purchase uuid,
  p_key text, p_entry_type text, p_actor_type callingagex.actor_type, p_actor uuid, p_reason text
)
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  w callingagex.wallets;
  v_lot uuid;
  v_recover integer;
  v_id bigint;
begin
  select id into v_id from callingagex.ledger_entries where idempotency_key = p_key;
  if found then return v_id; end if;
  if p_minutes is null or p_minutes <= 0 then
    raise exception 'minutes must be positive' using errcode = '22023';
  end if;

  w := callingagex._lock_wallet(p_org);
  insert into callingagex.minute_lots (org_id, source, minutes_total, minutes_remaining, rate_paise, purchase_id)
  values (p_org, p_source, p_minutes, p_minutes, p_rate_paise, p_purchase)
  returning id into v_lot;

  v_id := callingagex._post(p_org, p_entry_type, p_minutes, 0, 0, p_minutes, p_key,
                            v_lot, null, p_purchase, null, 0, 0, p_actor_type, p_actor, p_reason);
  update callingagex.wallets set lifetime_credited_minutes = lifetime_credited_minutes + p_minutes
   where org_id = p_org;

  v_recover := least(w.deficit_minutes, p_minutes);
  if v_recover > 0 then
    update callingagex.minute_lots set minutes_remaining = minutes_remaining - v_recover where id = v_lot;
    perform callingagex._post(p_org, 'deficit_recovery', 0, 0, -v_recover, v_recover, p_key || ':deficit',
                              v_lot, null, p_purchase, null, v_recover::bigint * p_rate_paise, 0,
                              'system', null, 'Overrun from earlier calls paid from this credit');
  end if;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------------- holds
-- Reserves minutes before a call or a batch of calls. Fails if the balance can't cover it.
create or replace function callingagex.reserve_minutes(
  p_org uuid, p_minutes integer, p_purpose text, p_ref uuid, p_key text,
  p_ttl interval default interval '24 hours'
)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  w callingagex.wallets;
  v_status callingagex.org_status;
  v_hold uuid;
begin
  select hold_id into v_hold from callingagex.ledger_entries where idempotency_key = p_key;
  if found then return v_hold; end if;
  if p_minutes is null or p_minutes <= 0 then
    raise exception 'minutes must be positive' using errcode = '22023';
  end if;

  w := callingagex._lock_wallet(p_org);
  select status into v_status from callingagex.organizations where id = p_org;
  if v_status <> 'active' then
    raise exception 'organization is not active' using errcode = 'P0001', hint = 'org_suspended';
  end if;
  if w.available_minutes < p_minutes then
    raise exception 'insufficient minutes' using errcode = 'P0001', hint = 'insufficient_minutes';
  end if;

  insert into callingagex.credit_holds (org_id, purpose, ref_id, minutes_held, minutes_remaining, expires_at)
  values (p_org, p_purpose, p_ref, p_minutes, p_minutes, now() + p_ttl)
  returning id into v_hold;
  perform callingagex._post(p_org, 'hold', -p_minutes, p_minutes, 0, p_minutes, p_key, null, v_hold);
  return v_hold;
end;
$$;

-- Returns whatever is left of a hold to the available balance.
create or replace function callingagex.release_hold(p_hold uuid, p_final_status text default 'released')
returns integer
language plpgsql
set search_path = ''
as $$
declare
  h callingagex.credit_holds;
  v_left integer;
begin
  select * into h from callingagex.credit_holds where id = p_hold;
  if not found then raise exception 'hold not found' using errcode = 'P0002'; end if;
  perform callingagex._lock_wallet(h.org_id);
  select * into h from callingagex.credit_holds where id = p_hold for update;
  if h.status <> 'active' then return 0; end if;

  v_left := h.minutes_remaining;
  if v_left > 0 then
    perform callingagex._post(h.org_id, 'hold_release', v_left, -v_left, 0, v_left,
                              'release:' || p_hold, null, p_hold);
  end if;
  update callingagex.credit_holds
     set minutes_remaining = 0,
         status = case when v_left = 0 and p_final_status = 'released' then 'settled' else p_final_status end,
         closed_at = now()
   where id = p_hold;
  return v_left;
end;
$$;

create or replace function callingagex.expire_holds()
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
  v_count integer := 0;
begin
  for v_id in
    select id from callingagex.credit_holds where status = 'active' and expires_at < now() order by expires_at
  loop
    perform callingagex.release_hold(v_id, 'expired');
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------------- usage
-- Charges a finished call: minutes come out of its hold first, then the available balance;
-- lots are consumed oldest first (so revenue per minute is exact). If paid minutes run out,
-- the rest becomes a deficit that the next credit pays off. Idempotent per p_key.
create or replace function callingagex.settle_usage(
  p_org uuid, p_hold uuid, p_call uuid, p_minutes integer, p_cost_per_minute_paise integer, p_key text
)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  h callingagex.credit_holds;
  lot record;
  v_hold_left integer := 0;
  v_from_hold integer := 0;
  v_left integer := p_minutes;
  v_take integer;
  v_held integer;
  v_n integer := 0;
begin
  if p_minutes is null or p_minutes < 0 then
    raise exception 'minutes must be zero or more' using errcode = '22023';
  end if;
  insert into callingagex.usage_settlements (idempotency_key, org_id, call_id, minutes)
  values (p_key, p_org, p_call, p_minutes)
  on conflict (idempotency_key) do nothing;
  if not found then return 0; end if;
  if p_minutes = 0 then return 0; end if;

  perform callingagex._lock_wallet(p_org);
  if p_hold is not null then
    select * into h from callingagex.credit_holds where id = p_hold and org_id = p_org for update;
    if found and h.status = 'active' then
      v_hold_left := h.minutes_remaining;
    end if;
  end if;
  v_from_hold := least(v_hold_left, p_minutes);

  for lot in
    select id, minutes_remaining, rate_paise from callingagex.minute_lots
     where org_id = p_org and minutes_remaining > 0
     order by created_at, id
     for update
  loop
    exit when v_left = 0;
    v_take := least(lot.minutes_remaining, v_left);
    v_held := least(v_take, v_hold_left);
    update callingagex.minute_lots set minutes_remaining = minutes_remaining - v_take where id = lot.id;
    perform callingagex._post(p_org, 'usage', -(v_take - v_held), -v_held, 0, v_take,
                              p_key || ':' || v_n, lot.id, p_hold, null, p_call,
                              v_take::bigint * lot.rate_paise,
                              v_take::bigint * p_cost_per_minute_paise);
    v_hold_left := v_hold_left - v_held;
    v_left := v_left - v_take;
    v_n := v_n + 1;
  end loop;

  if v_left > 0 then
    -- No paid minutes left: record the overrun as a deficit (revenue recognised on recovery).
    v_held := least(v_left, v_hold_left);
    perform callingagex._post(p_org, 'usage', -(v_left - v_held), -v_held, v_left, v_left,
                              p_key || ':deficit', null, p_hold, null, p_call, 0,
                              v_left::bigint * p_cost_per_minute_paise);
  end if;

  if v_from_hold > 0 then
    update callingagex.credit_holds set minutes_remaining = minutes_remaining - v_from_hold where id = p_hold;
  end if;
  update callingagex.wallets set lifetime_used_minutes = lifetime_used_minutes + p_minutes
   where org_id = p_org;
  return p_minutes;
end;
$$;

-- ---------------------------------------------------------------------------------- adjustments
-- Staff correction. Positive = free minutes (rate 0). Negative = removes available minutes.
create or replace function callingagex.adjust_minutes(
  p_org uuid, p_delta integer, p_reason text, p_actor uuid, p_key text
)
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  w callingagex.wallets;
  lot record;
  v_left integer;
  v_take integer;
  v_n integer := 0;
  v_id bigint;
begin
  if p_reason is null or char_length(trim(p_reason)) < 5 then
    raise exception 'a reason is required' using errcode = '22023';
  end if;
  if p_delta is null or p_delta = 0 then
    raise exception 'delta must not be zero' using errcode = '22023';
  end if;
  if p_delta > 0 then
    return callingagex.credit_minutes(p_org, 'adjustment', p_delta, 0, null, p_key,
                                      'adjustment_credit', 'staff', p_actor, p_reason);
  end if;

  select id into v_id from callingagex.ledger_entries where idempotency_key = p_key || ':0';
  if found then return v_id; end if;
  w := callingagex._lock_wallet(p_org);
  if w.available_minutes < -p_delta then
    raise exception 'cannot remove more than the available minutes'
      using errcode = 'P0001', hint = 'insufficient_minutes';
  end if;
  v_left := -p_delta;
  for lot in
    select id, minutes_remaining from callingagex.minute_lots
     where org_id = p_org and minutes_remaining > 0 order by created_at, id for update
  loop
    exit when v_left = 0;
    v_take := least(lot.minutes_remaining, v_left);
    update callingagex.minute_lots set minutes_remaining = minutes_remaining - v_take where id = lot.id;
    v_id := callingagex._post(p_org, 'adjustment_debit', -v_take, 0, 0, v_take, p_key || ':' || v_n,
                              lot.id, null, null, null, 0, 0, 'staff', p_actor, p_reason);
    v_left := v_left - v_take;
    v_n := v_n + 1;
  end loop;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------------- purchases
-- Indian financial year label for a date, e.g. 2026-11-22 → '2026-27'.
create or replace function callingagex.financial_year(p_at timestamptz)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when extract(month from (p_at at time zone 'Asia/Kolkata')) >= 4
      then extract(year from (p_at at time zone 'Asia/Kolkata'))::int::text || '-' ||
           lpad(((extract(year from (p_at at time zone 'Asia/Kolkata'))::int + 1) % 100)::text, 2, '0')
    else (extract(year from (p_at at time zone 'Asia/Kolkata'))::int - 1)::text || '-' ||
         lpad((extract(year from (p_at at time zone 'Asia/Kolkata'))::int % 100)::text, 2, '0')
  end
$$;

-- Confirms an offline payment: GST split by state, gapless receipt number, minutes credited.
-- Calling it again for an already-confirmed purchase is a no-op.
create or replace function callingagex.confirm_purchase(p_purchase uuid, p_actor uuid)
returns callingagex.purchases
language plpgsql
set search_path = ''
as $$
declare
  p callingagex.purchases;
  o callingagex.organizations;
  s callingagex.platform_settings;
  v_fy text;
  v_no integer;
  v_cgst bigint := 0;
  v_sgst bigint := 0;
  v_igst bigint := 0;
begin
  select * into p from callingagex.purchases where id = p_purchase;
  if not found then raise exception 'purchase not found' using errcode = 'P0002'; end if;
  perform callingagex._lock_wallet(p.org_id);
  select * into p from callingagex.purchases where id = p_purchase for update;
  if p.status = 'confirmed' then return p; end if;
  if p.status <> 'pending' then
    raise exception 'only pending purchases can be confirmed' using errcode = 'P0001', hint = 'invalid_state';
  end if;

  select * into s from callingagex.platform_settings where id = 1;
  if s.require_two_person_purchase and p.recorded_by = p_actor then
    raise exception 'another staff member must confirm this purchase'
      using errcode = 'P0001', hint = 'two_person_rule';
  end if;
  select * into o from callingagex.organizations where id = p.org_id;
  if o.state_code is null or s.company_state_code is null then
    raise exception 'the customer state and the company state must be set to calculate GST'
      using errcode = 'P0001', hint = 'state_required';
  end if;

  if o.state_code = s.company_state_code then
    v_cgst := p.gst_paise / 2;
    v_sgst := p.gst_paise - v_cgst;
  else
    v_igst := p.gst_paise;
  end if;

  v_fy := callingagex.financial_year(now());
  insert into callingagex.receipt_sequences (financial_year) values (v_fy) on conflict do nothing;
  update callingagex.receipt_sequences set last_number = last_number + 1
   where financial_year = v_fy returning last_number into v_no;

  update callingagex.purchases
     set status = 'confirmed',
         gst_type = case when v_igst > 0 or o.state_code <> s.company_state_code then 'igst' else 'cgst_sgst' end,
         cgst_paise = v_cgst, sgst_paise = v_sgst, igst_paise = v_igst,
         receipt_number = s.receipt_prefix || '/' || v_fy || '/' || lpad(v_no::text, 5, '0'),
         buyer_snapshot = jsonb_build_object(
           'name', coalesce(o.billing_name, o.name), 'gstin', o.gstin, 'state_code', o.state_code,
           'address', o.billing_address),
         seller_snapshot = jsonb_build_object(
           'name', s.company_legal_name, 'gstin', s.company_gstin, 'state_code', s.company_state_code,
           'address', s.company_address, 'support_email', s.support_email),
         confirmed_by = p_actor, confirmed_at = now()
   where id = p_purchase
  returning * into p;

  perform callingagex.credit_minutes(p.org_id, 'purchase', p.minutes, p.rate_paise, p.id,
                                     'purchase:' || p.id, 'purchase_credit', 'staff', p_actor, null);
  if p.purchase_request_id is not null then
    update callingagex.purchase_requests
       set status = 'fulfilled', handled_by = p_actor, handled_at = now()
     where id = p.purchase_request_id and status = 'open';
  end if;
  return p;
end;
$$;

-- Voids a purchase. A confirmed one can only be voided while none of its minutes were used.
create or replace function callingagex.void_purchase(p_purchase uuid, p_actor uuid, p_reason text)
returns callingagex.purchases
language plpgsql
set search_path = ''
as $$
declare
  p callingagex.purchases;
  w callingagex.wallets;
  l callingagex.minute_lots;
begin
  if p_reason is null or char_length(trim(p_reason)) < 5 then
    raise exception 'a reason is required' using errcode = '22023';
  end if;
  select * into p from callingagex.purchases where id = p_purchase;
  if not found then raise exception 'purchase not found' using errcode = 'P0002'; end if;
  w := callingagex._lock_wallet(p.org_id);
  select * into p from callingagex.purchases where id = p_purchase for update;
  if p.status = 'void' then return p; end if;

  if p.status = 'confirmed' then
    select * into l from callingagex.minute_lots where purchase_id = p.id for update;
    if l.minutes_remaining <> l.minutes_total or w.available_minutes < p.minutes then
      raise exception 'minutes from this purchase were already used; use an adjustment instead'
        using errcode = 'P0001', hint = 'minutes_used';
    end if;
    update callingagex.minute_lots set minutes_remaining = 0 where id = l.id;
    perform callingagex._post(p.org_id, 'purchase_void', -p.minutes, 0, 0, p.minutes,
                              'void:' || p.id, l.id, null, p.id, null, 0, 0, 'staff', p_actor, p_reason);
  end if;

  update callingagex.purchases
     set status = 'void', voided_by = p_actor, voided_at = now(), void_reason = p_reason
   where id = p_purchase
  returning * into p;
  return p;
end;
$$;

-- ---------------------------------------------------------------------------------- invariants
create or replace function callingagex.check_wallet_invariants()
returns table (org_id uuid, problem text)
language sql
stable
set search_path = ''
as $$
  with l as (
    select org_id, sum(available_delta)::bigint as a, sum(held_delta)::bigint as h
    from callingagex.ledger_entries group by org_id
  ), lots as (
    select org_id, sum(minutes_remaining)::bigint as r from callingagex.minute_lots group by org_id
  ), holds as (
    select org_id, sum(minutes_remaining)::bigint as r
    from callingagex.credit_holds where status = 'active' group by org_id
  )
  select w.org_id, 'I1 available/held do not match the ledger'
    from callingagex.wallets w left join l on l.org_id = w.org_id
   where w.available_minutes <> coalesce(l.a, 0) or w.held_minutes <> coalesce(l.h, 0)
  union all
  select w.org_id, 'I2 lots do not match available + held + deficit'
    from callingagex.wallets w left join lots on lots.org_id = w.org_id
   where coalesce(lots.r, 0) <> w.available_minutes + w.held_minutes + w.deficit_minutes
  union all
  select w.org_id, 'I3 held does not match active holds'
    from callingagex.wallets w left join holds on holds.org_id = w.org_id
   where w.held_minutes <> coalesce(holds.r, 0)
$$;

-- ---------------------------------------------------------------------------------- RLS (customer reads)
alter table callingagex.plans enable row level security;
alter table callingagex.wallets enable row level security;
alter table callingagex.minute_lots enable row level security;
alter table callingagex.purchase_requests enable row level security;
alter table callingagex.purchases enable row level security;
alter table callingagex.receipt_sequences enable row level security;
alter table callingagex.credit_holds enable row level security;
alter table callingagex.ledger_entries enable row level security;
alter table callingagex.usage_settlements enable row level security;

grant select on callingagex.plans to callingagex_user;
grant select on callingagex.wallets to callingagex_user;
grant select, insert, update on callingagex.purchase_requests to callingagex_user;
grant select on callingagex.purchases to callingagex_user;
grant select on callingagex.ledger_entries to callingagex_user;
grant execute on function callingagex.gst_paise(bigint, integer) to callingagex_user;

create policy plans_select on callingagex.plans
  for select to callingagex_user using (is_active and visibility = 'public');
create policy wallets_select on callingagex.wallets
  for select to callingagex_user using (callingagex.has_org_role(org_id, 'viewer'));
create policy ledger_select on callingagex.ledger_entries
  for select to callingagex_user using (callingagex.has_org_role(org_id, 'manager'));
create policy purchases_select on callingagex.purchases
  for select to callingagex_user using (callingagex.has_org_role(org_id, 'manager'));
create policy purchase_requests_select on callingagex.purchase_requests
  for select to callingagex_user using (callingagex.has_org_role(org_id, 'manager'));
create policy purchase_requests_insert on callingagex.purchase_requests
  for insert to callingagex_user
  with check (
    callingagex.has_org_role(org_id, 'admin')
    and requested_by = callingagex.current_user_id()
    and status = 'open'
  );
create policy purchase_requests_cancel on callingagex.purchase_requests
  for update to callingagex_user
  using (callingagex.has_org_role(org_id, 'admin') and status = 'open')
  with check (callingagex.has_org_role(org_id, 'admin') and status in ('open', 'cancelled'));
