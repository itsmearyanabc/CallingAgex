-- 0011 — white-label resellers: branding, custom domains, minute transfers. Additive only.

-- ---------------------------------------------------------------------------------- ledger types
-- Two new entry types for moving minutes between a reseller and its clients.
alter table callingagex.ledger_entries drop constraint ledger_entries_entry_type_check;
alter table callingagex.ledger_entries add constraint ledger_entries_entry_type_check check (entry_type in (
  'purchase_credit', 'grant_credit', 'adjustment_credit', 'adjustment_debit',
  'hold', 'hold_release', 'usage', 'deficit_recovery', 'purchase_void',
  'transfer_out', 'transfer_in'));

-- ---------------------------------------------------------------------------------- branding
create table callingagex.org_branding (
  org_id            uuid primary key references callingagex.organizations (id),
  brand_name        text not null check (char_length(brand_name) between 2 and 60),
  -- An https URL, or a small inline image (data:image/png|jpeg|webp|svg+xml;base64,…).
  logo_url          text check (char_length(logo_url) <= 120000
                      and (logo_url ~ '^https://' or logo_url ~ '^data:image/(png|jpeg|webp|svg\+xml);base64,')),
  primary_color     text check (primary_color ~ '^#[0-9a-fA-F]{6}$'),
  support_email     extensions.citext check (char_length(support_email) <= 200),
  support_phone     text check (char_length(support_phone) <= 30),
  website           text check (char_length(website) <= 200 and website ~ '^https?://'),
  custom_domain     extensions.citext unique
                      check (custom_domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$'),
  domain_status     text not null default 'none' check (domain_status in ('none', 'pending', 'active', 'failed')),
  domain_note       text check (char_length(domain_note) <= 300),
  domain_checked_at timestamptz,
  updated_by        uuid,
  updated_at        timestamptz not null default now()
);

-- ---------------------------------------------------------------------------------- transfers
/**
 * Moves available minutes between a reseller and one of its clients (either direction).
 * Minutes leave the sender's oldest lots first and arrive as lots with the same per-minute rate,
 * so our revenue is still recognised at the price the reseller paid, when the client uses them.
 * Idempotent per p_key.
 */
create or replace function callingagex.transfer_minutes(
  p_from uuid, p_to uuid, p_minutes integer, p_key text,
  p_actor_type callingagex.actor_type, p_actor uuid, p_reason text
)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  f callingagex.organizations;
  t callingagex.organizations;
  w callingagex.wallets;
  lot record;
  v_left integer := p_minutes;
  v_take integer;
  v_n integer := 0;
begin
  if exists (select 1 from callingagex.ledger_entries where idempotency_key = p_key || ':out:0') then
    return p_minutes;
  end if;
  if p_minutes is null or p_minutes <= 0 then
    raise exception 'minutes must be positive' using errcode = '22023';
  end if;
  select * into f from callingagex.organizations where id = p_from;
  select * into t from callingagex.organizations where id = p_to;
  if f.id is null or t.id is null then
    raise exception 'organization not found' using errcode = 'P0002';
  end if;
  if not ((f.type = 'reseller' and t.type = 'reseller_client' and t.parent_org_id = f.id)
       or (t.type = 'reseller' and f.type = 'reseller_client' and f.parent_org_id = t.id)) then
    raise exception 'minutes can only move between a reseller and its own clients'
      using errcode = 'P0001', hint = 'not_related';
  end if;

  -- Lock both wallets in a fixed order so concurrent transfers can't deadlock.
  if p_from < p_to then
    w := callingagex._lock_wallet(p_from);
    perform callingagex._lock_wallet(p_to);
  else
    perform callingagex._lock_wallet(p_to);
    w := callingagex._lock_wallet(p_from);
  end if;
  if w.available_minutes < p_minutes then
    raise exception 'not enough available minutes to transfer' using errcode = 'P0001', hint = 'insufficient_minutes';
  end if;

  for lot in
    select id, minutes_remaining, rate_paise from callingagex.minute_lots
     where org_id = p_from and minutes_remaining > 0
     order by created_at, id
     for update
  loop
    exit when v_left = 0;
    v_take := least(lot.minutes_remaining, v_left);
    update callingagex.minute_lots set minutes_remaining = minutes_remaining - v_take where id = lot.id;
    perform callingagex._post(p_from, 'transfer_out', -v_take, 0, 0, v_take, p_key || ':out:' || v_n,
                              lot.id, null, null, null, 0, 0, p_actor_type, p_actor, p_reason);
    perform callingagex.credit_minutes(p_to, 'transfer', v_take, lot.rate_paise, null,
                                       p_key || ':in:' || v_n, 'transfer_in', p_actor_type, p_actor, p_reason);
    v_left := v_left - v_take;
    v_n := v_n + 1;
  end loop;
  if v_left > 0 then
    raise exception 'minute lots do not cover the available balance' using errcode = 'P0001';
  end if;
  -- Minutes given to a client are not "credited" to the reseller's lifetime total.
  if t.type = 'reseller' then
    update callingagex.wallets set lifetime_credited_minutes = lifetime_credited_minutes - p_minutes
     where org_id = p_to;
  end if;
  return p_minutes;
end;
$$;

alter table callingagex.org_branding enable row level security;

-- ---------------------------------------------------------------------------------- wholesale plans
-- Members of a reseller organization may also read active plans with visibility 'reseller'.
-- (The API decides per organization which plans are offered.)
drop policy plans_select on callingagex.plans;
create policy plans_select on callingagex.plans
  for select to callingagex_user using (
    is_active and (
      visibility = 'public'
      or (visibility = 'reseller' and exists (
            select 1 from callingagex.org_members m
            join callingagex.organizations o on o.id = m.org_id
            where m.user_id = callingagex.current_user_id() and o.type = 'reseller'))));
