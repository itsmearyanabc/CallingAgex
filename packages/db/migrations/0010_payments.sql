-- 0010 — online payments (Razorpay). Additive only.

-- One row per checkout attempt. The amount is copied from the plan in our database when the
-- order is created; the browser never decides the price.
create table callingagex.payment_orders (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references callingagex.organizations (id),
  plan_id            uuid not null references callingagex.plans (id),
  plan_snapshot      jsonb not null,
  minutes            integer not null check (minutes > 0),
  rate_paise         integer not null check (rate_paise > 0),
  subtotal_paise     bigint not null,
  gst_rate_bp        integer not null,
  gst_paise          bigint not null,
  total_paise        bigint not null check (total_paise > 0),
  gateway            text not null default 'razorpay' check (gateway in ('razorpay')),
  gateway_order_id   text unique,
  gateway_payment_id text unique,
  status             text not null default 'created'
                       check (status in ('created', 'paid', 'failed', 'expired', 'refunded', 'review')),
  method             text check (char_length(method) <= 40),
  last_error         text check (char_length(last_error) <= 500),
  purchase_id        uuid references callingagex.purchases (id),
  refund_id          text,
  refunded_at        timestamptz,
  refunded_by        uuid,
  created_by         uuid not null,
  created_at         timestamptz not null default now(),
  paid_at            timestamptz,
  updated_at         timestamptz not null default now(),
  constraint payment_orders_math check (
    subtotal_paise = minutes::bigint * rate_paise
    and gst_paise = callingagex.gst_paise(subtotal_paise, gst_rate_bp)
    and total_paise = subtotal_paise + gst_paise)
);
create index payment_orders_org_idx on callingagex.payment_orders (org_id, created_at desc);
create index payment_orders_open_idx on callingagex.payment_orders (created_at) where status = 'created';
create trigger payment_orders_updated_at before update on callingagex.payment_orders
  for each row execute function callingagex.set_updated_at();

-- Every webhook we receive, stored before processing (dedupe on the gateway's event id).
create table callingagex.gateway_events (
  id           bigint generated always as identity primary key,
  gateway      text not null,
  event_id     text not null,
  event_type   text not null,
  payload      jsonb not null,
  received_at  timestamptz not null default now(),
  processed_at timestamptz,
  error        text check (char_length(error) <= 500),
  unique (gateway, event_id)
);

alter table callingagex.payment_orders enable row level security;
alter table callingagex.gateway_events enable row level security;
