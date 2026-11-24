-- 0008 — sales leads from the public website's contact form. Additive only.
create table callingagex.sales_leads (
  id                uuid primary key default gen_random_uuid(),
  name              text not null check (char_length(name) between 2 and 120),
  email             extensions.citext not null check (char_length(email) <= 254),
  phone             text check (char_length(phone) <= 20),
  company           text check (char_length(company) <= 150),
  use_case          text check (use_case in ('lead_qualification', 'reminders', 'feedback', 'support', 'other')),
  monthly_minutes   text check (monthly_minutes in ('under_1000', '1000_10000', '10000_50000', 'over_50000')),
  message           text check (char_length(message) <= 3000),
  source_page       text check (char_length(source_page) <= 200),
  language          text check (language in ('en', 'hi')),
  status            text not null default 'new' check (status in ('new', 'contacted', 'qualified', 'won', 'lost', 'spam')),
  assignee          uuid,
  staff_notes       text check (char_length(staff_notes) <= 5000),
  ip                inet,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index sales_leads_status_idx on callingagex.sales_leads (status, created_at desc);
create trigger sales_leads_updated_at before update on callingagex.sales_leads
  for each row execute function callingagex.set_updated_at();

-- Staff-only: no customer role grants. The API writes it through its service connection.
alter table callingagex.sales_leads enable row level security;
