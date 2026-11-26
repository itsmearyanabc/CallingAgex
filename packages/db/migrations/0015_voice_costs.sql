-- Real cost per call: what each call consumed (speech, AI model) and its post-call summary.
-- Additive only.
alter table callingagex.voice_calls
  add column usage jsonb not null default '{}'::jsonb check (jsonb_typeof(usage) = 'object'),
  add column cost_paise integer check (cost_paise >= 0),
  add column summary_state text not null default 'none'
    check (summary_state in ('none', 'pending', 'done', 'failed'));

-- Our own voice engine (on Plivo) becomes the default calling account: cost estimates and the
-- provider balance in the admin panel follow it. The old account stays (history), unchanged.
update callingagex.provider_accounts set is_default = false where is_default and provider_code <> 'plivo';
update callingagex.provider_accounts set is_default = true where provider_code = 'plivo';
