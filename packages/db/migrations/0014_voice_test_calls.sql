-- 0014 — self-serve agents: per-call contact details (e.g. the name for a test call). Additive only.
alter table callingagex.voice_calls add column contact_vars jsonb not null default '{}'::jsonb
  check (jsonb_typeof(contact_vars) = 'object');
create index voice_calls_test_idx on callingagex.voice_calls (org_id, created_at) where purpose = 'test';
