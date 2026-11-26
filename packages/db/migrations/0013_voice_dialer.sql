-- 0013 — dialer for our own voice engine (one telephony call per campaign contact). Additive only.

-- Plivo as a telephony account (cost per minute is an estimate of telephony + speech + AI;
-- staff can adjust it). The old provider stays until its code is removed.
alter table callingagex.provider_accounts drop constraint provider_accounts_provider_code_check;
alter table callingagex.provider_accounts add constraint provider_accounts_provider_code_check
  check (provider_code in ('humanawaaz', 'plivo'));
insert into callingagex.provider_accounts (provider_code, label, credential_env_var, cost_per_minute_paise, is_default)
select 'plivo', 'Plivo (voice engine)', 'PLIVO_AUTH_ID', 200, false
where not exists (select 1 from callingagex.provider_accounts where provider_code = 'plivo');

-- Calls placed by our own engine have no provider-side agent.
alter table callingagex.calls alter column provider_agent_id drop not null;

-- One minute reservation per call.
alter table callingagex.credit_holds drop constraint credit_holds_purpose_check;
alter table callingagex.credit_holds add constraint credit_holds_purpose_check
  check (purpose in ('test_call', 'campaign_chunk', 'voice_call'));

alter table callingagex.voice_calls add column hold_id uuid references callingagex.credit_holds (id);

-- The dialer picks the next contact per running campaign quickly.
create index if not exists campaign_recipients_pending_idx
  on callingagex.campaign_recipients (campaign_id, id) where status = 'pending';
create index if not exists voice_calls_stale_idx
  on callingagex.voice_calls (created_at) where ended_at is null;
