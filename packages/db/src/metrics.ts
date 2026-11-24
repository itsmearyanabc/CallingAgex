import type { Sql, Tx } from './index';

/**
 * Platform metrics: the single source of truth for the admin dashboard, reports, staff alerts
 * and the daily summary (design §7.3). Periods are [start, end) instants; callers derive them
 * from India-time day boundaries with `istRange`.
 */

type Db = Sql | Tx;

/** India-time calendar helpers. */
export function istToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
}

export function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Instant at which an India-time date begins (IST is a fixed UTC+05:30). */
export function istStart(iso: string): Date {
  return new Date(`${iso}T00:00:00+05:30`);
}

export type Period = 'today' | 'yesterday' | '7d' | '30d' | 'mtd' | 'last_month';

/** Inclusive India dates for a named period. */
export function periodDates(period: Period, now = new Date()): { from: string; to: string } {
  const today = istToday(now);
  switch (period) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday':
      return { from: addDaysIso(today, -1), to: addDaysIso(today, -1) };
    case '7d':
      return { from: addDaysIso(today, -6), to: today };
    case '30d':
      return { from: addDaysIso(today, -29), to: today };
    case 'mtd':
      return { from: `${today.slice(0, 8)}01`, to: today };
    case 'last_month': {
      const firstThis = `${today.slice(0, 8)}01`;
      const lastPrev = addDaysIso(firstThis, -1);
      return { from: `${lastPrev.slice(0, 8)}01`, to: lastPrev };
    }
  }
}

export interface Kpis {
  purchases: number;
  revenue_sold_paise: number;
  gst_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  igst_paise: number;
  gross_receipts_paise: number;
  minutes_sold: number;
  minutes_granted: number;
  minutes_used: number;
  revenue_consumed_paise: number;
  provider_cost_paise: number;
  internal_minutes: number;
  gross_margin_paise: number;
  margin_pct: number | null;
  calls_attempted: number;
  calls_answered: number;
  answer_rate: number | null;
  signups: number;
  new_orgs: number;
  new_paying_orgs: number;
}

/** Money, minutes, calls and growth for [from, to] India dates (inclusive). */
export async function platformKpis(db: Db, from: string, to: string): Promise<Kpis> {
  const start = istStart(from);
  const end = istStart(addDaysIso(to, 1));
  const [sold] = await db<Record<string, string>[]>`
    select count(*) as purchases,
           coalesce(sum(subtotal_paise), 0) as revenue_sold_paise,
           coalesce(sum(gst_paise), 0) as gst_paise, coalesce(sum(cgst_paise), 0) as cgst_paise,
           coalesce(sum(sgst_paise), 0) as sgst_paise, coalesce(sum(igst_paise), 0) as igst_paise,
           coalesce(sum(total_paise), 0) as gross_receipts_paise,
           coalesce(sum(minutes), 0) as minutes_sold
    from callingagex.purchases
    where status = 'confirmed' and confirmed_at >= ${start} and confirmed_at < ${end}`;
  const [ledger] = await db<Record<string, string>[]>`
    select coalesce(sum(minutes) filter (where entry_type in ('grant_credit', 'adjustment_credit')), 0) as minutes_granted,
           coalesce(sum(revenue_paise) filter (where entry_type in ('usage', 'deficit_recovery')), 0) as revenue_consumed_paise,
           coalesce(sum(cost_paise), 0) as ledger_cost_paise
    from callingagex.ledger_entries
    where created_at >= ${start} and created_at < ${end}`;
  // Minutes and calls by call date. Internal calls cost us provider minutes but earn nothing.
  const [calls] = await db<Record<string, string>[]>`
    select coalesce(sum(billed_minutes) filter (where billing_state = 'settled'), 0) as minutes_used,
           coalesce(sum(ceil(duration_seconds / 60.0)) filter (
             where billing_state = 'internal' and status = 'answered'), 0) as internal_minutes,
           count(*) as attempted, count(*) filter (where status = 'answered') as answered
    from callingagex.calls
    where provider_created_at >= ${start} and provider_created_at < ${end}`;
  const [cost] = await db<{ cost: number }[]>`
    select coalesce((select cost_per_minute_paise from callingagex.provider_accounts where is_default), 250)::int as cost`;
  const [growth] = await db<Record<string, string>[]>`
    select (select count(*) from callingagex.profiles where created_at >= ${start} and created_at < ${end}) as signups,
           (select count(*) from callingagex.organizations where created_at >= ${start} and created_at < ${end}) as new_orgs,
           (select count(*) from (
              select org_id, min(confirmed_at) as first from callingagex.purchases
              where status = 'confirmed' group by org_id) f
            where f.first >= ${start} and f.first < ${end}) as new_paying_orgs`;
  const n = (v: string | undefined) => Number(v ?? 0);
  const internal = n(calls!.internal_minutes);
  const providerCost = n(ledger!.ledger_cost_paise) + internal * cost!.cost;
  const revenue = n(ledger!.revenue_consumed_paise);
  const attempted = n(calls!.attempted);
  const answered = n(calls!.answered);
  return {
    purchases: n(sold!.purchases),
    revenue_sold_paise: n(sold!.revenue_sold_paise),
    gst_paise: n(sold!.gst_paise),
    cgst_paise: n(sold!.cgst_paise),
    sgst_paise: n(sold!.sgst_paise),
    igst_paise: n(sold!.igst_paise),
    gross_receipts_paise: n(sold!.gross_receipts_paise),
    minutes_sold: n(sold!.minutes_sold),
    minutes_granted: n(ledger!.minutes_granted),
    minutes_used: n(calls!.minutes_used),
    revenue_consumed_paise: revenue,
    provider_cost_paise: providerCost,
    internal_minutes: internal,
    gross_margin_paise: revenue - providerCost,
    margin_pct: revenue > 0 ? (revenue - providerCost) / revenue : null,
    calls_attempted: attempted,
    calls_answered: answered,
    answer_rate: attempted ? answered / attempted : null,
    signups: n(growth!.signups),
    new_orgs: n(growth!.new_orgs),
    new_paying_orgs: n(growth!.new_paying_orgs),
  };
}

export interface PoolStatus {
  /** Last balance staff entered from the provider's console, or null if never entered. */
  last_entry: { balance_minutes: number; recorded_at: Date } | null;
  /** Provider minutes consumed by answered calls since that entry. */
  used_since_entry: number;
  estimate_minutes: number | null;
  /** Minutes customers have paid for but not used yet (what we owe in service). */
  liability_minutes: number;
  liability_paise: number;
  coverage: number | null;
  burn_per_day: number;
  days_left: number | null;
}

/** Estimated provider pool, our liability to customers, and how well one covers the other. */
export async function poolStatus(db: Db): Promise<PoolStatus> {
  const [entry] = await db<{ balance_minutes: number; recorded_at: Date }[]>`
    select e.balance_minutes, e.recorded_at from callingagex.provider_pool_entries e
    join callingagex.provider_accounts a on a.id = e.provider_account_id and a.is_default
    order by e.recorded_at desc limit 1`;
  const [used] = await db<{ since: string; week: string }[]>`
    select coalesce(sum(ceil(duration_seconds / 60.0)) filter (
             where ${entry ? db`provider_created_at >= ${entry.recorded_at}` : db`false`}), 0) as since,
           coalesce(sum(ceil(duration_seconds / 60.0)) filter (
             where provider_created_at >= now() - interval '7 days'), 0) as week
    from callingagex.calls where status = 'answered'
      and provider_created_at >= least(now() - interval '7 days', ${entry?.recorded_at ?? new Date()})`;
  const [liability] = await db<{ minutes: string; paise: string; deficit: string }[]>`
    select coalesce((select sum(minutes_remaining) from callingagex.minute_lots), 0) as minutes,
           coalesce((select sum(minutes_remaining::bigint * rate_paise) from callingagex.minute_lots), 0) as paise,
           coalesce((select sum(deficit_minutes) from callingagex.wallets), 0) as deficit`;
  const usedSince = Number(used!.since);
  const estimate = entry ? entry.balance_minutes - usedSince : null;
  const liabilityMinutes = Math.max(0, Number(liability!.minutes) - Number(liability!.deficit));
  const burn = Number(used!.week) / 7;
  return {
    last_entry: entry ?? null,
    used_since_entry: usedSince,
    estimate_minutes: estimate,
    liability_minutes: liabilityMinutes,
    liability_paise: Number(liability!.paise),
    coverage: estimate == null ? null : liabilityMinutes > 0 ? estimate / liabilityMinutes : null,
    burn_per_day: Math.round(burn * 10) / 10,
    days_left: estimate == null || burn <= 0 ? null : Math.floor(estimate / burn),
  };
}

/** The one check that must run outside the worker: is the worker alive? */
export async function workerStaleAlert(db: Db): Promise<AlertCondition | null> {
  const [beat] = await db<{ age: number | null }[]>`
    select extract(epoch from now() - max(last_beat_at))::int as age from callingagex.worker_heartbeats`;
  if (beat?.age != null && beat.age <= 120) return null;
  return {
    key: 'worker_stale',
    severity: 'critical',
    title: beat?.age == null ? 'Worker has never reported in' : `Worker silent for ${beat.age} s`,
    body: 'Campaigns, billing and transcripts are not progressing. Check the worker container.',
  };
}

export interface AlertCondition {
  key: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  body?: string;
}

/** Every problem that is true right now (design §7.10-B). Pure read; `syncAlerts` stores them. */
export async function evaluateAlerts(db: Db): Promise<AlertCondition[]> {
  const out: AlertCondition[] = [];
  const pool = await poolStatus(db);
  if (pool.coverage != null && pool.coverage < 1.2) {
    out.push({
      key: 'pool_coverage',
      severity: pool.coverage < 1 ? 'critical' : 'warning',
      title: `Provider pool covers ${pool.coverage.toFixed(2)}× of unused customer minutes`,
      body: `Estimated pool ${pool.estimate_minutes} min vs ${pool.liability_minutes} min owed. Top up the provider pool, then record the new balance.`,
    });
  } else if (pool.last_entry == null && pool.liability_minutes > 0) {
    out.push({
      key: 'pool_unknown',
      severity: 'warning',
      title: 'Provider pool balance has never been recorded',
      body: 'Record the current balance from the provider console on the Provider & pool page.',
    });
  }
  const [flags] = await db<{ dispatch_paused: boolean; dispatch_paused_reason: string | null }[]>`
    select dispatch_paused, dispatch_paused_reason from callingagex.platform_flags where id = 1`;
  if (flags?.dispatch_paused) {
    out.push({
      key: 'dispatch_paused',
      severity: 'critical',
      title: 'Calling is paused platform-wide',
      body: `Reason: ${flags.dispatch_paused_reason ?? 'not given'}. Resume from the System page once fixed.`,
    });
  }
  const stale = await workerStaleAlert(db);
  if (stale) out.push(stale);
  const invariants = await db<{ org_id: string; problem: string }[]>`
    select * from callingagex.check_wallet_invariants()`;
  if (invariants.length) {
    out.push({
      key: 'wallet_invariants',
      severity: 'critical',
      title: `Wallet check failed for ${invariants.length} organization(s)`,
      body: invariants
        .slice(0, 5)
        .map((p) => `${p.org_id}: ${p.problem}`)
        .join('\n'),
    });
  }
  const [stuck] = await db<{ n: number }[]>`
    select count(*)::int as n from callingagex.dispatch_chunks
    where status in ('sending', 'sent') and sent_at < now() - interval '45 minutes'`;
  if (stuck!.n > 0) {
    out.push({
      key: 'chunks_stuck',
      severity: 'warning',
      title: `${stuck!.n} calling batch(es) running for over 45 minutes`,
      body: 'Check the lanes on the System page.',
    });
  }
  const [errors] = await db<{ total: number; failed: number }[]>`
    select count(*)::int as total, count(*) filter (where error_code is not null)::int as failed
    from callingagex.provider_api_log where created_at > now() - interval '15 minutes'`;
  if (errors!.total >= 10 && errors!.failed / errors!.total > 0.2) {
    out.push({
      key: 'provider_errors',
      severity: 'warning',
      title: `Provider errors: ${errors!.failed} of ${errors!.total} requests failed in 15 min`,
    });
  }
  const [payments] = await db<{ n: number }[]>`
    select count(*)::int as n from callingagex.payment_orders where status = 'review'`;
  if (payments!.n) {
    out.push({
      key: 'payments_review',
      severity: 'critical',
      title: `${payments!.n} online payment(s) received but not credited`,
      body: 'The customer paid but minutes were not added (amount mismatch or missing GST details). Check Admin → Online payments.',
    });
  }
  const [work] = await db<{ overdue_tasks: number; old_requests: number; open_support: number }[]>`
    select (select count(*)::int from callingagex.agent_setup_tasks
              where status in ('open', 'in_progress') and due_at < now()) as overdue_tasks,
           (select count(*)::int from callingagex.purchase_requests
              where status = 'open' and created_at < now() - interval '4 hours') as old_requests,
           (select count(*)::int from callingagex.support_requests
              where status = 'open' and created_at < now() - interval '24 hours') as open_support`;
  if (work!.overdue_tasks) {
    out.push({
      key: 'setup_overdue',
      severity: 'warning',
      title: `${work!.overdue_tasks} agent setup task(s) past their deadline`,
    });
  }
  if (work!.old_requests) {
    out.push({
      key: 'purchase_requests_waiting',
      severity: 'info',
      title: `${work!.old_requests} purchase request(s) waiting over 4 hours`,
    });
  }
  if (work!.open_support) {
    out.push({
      key: 'support_waiting',
      severity: 'info',
      title: `${work!.open_support} support request(s) unanswered for over a day`,
    });
  }
  return out;
}

/**
 * Stores the current alert set: opens new ones, refreshes existing ones and resolves the ones
 * that cleared. Returns the alerts that should be sent out now (new, or escalated in severity).
 */
export async function syncAlerts(
  db: Db,
  current: AlertCondition[],
  /** Only manage these keys (e.g. the API's worker watchdog); default: every key. */
  scope?: string[],
): Promise<AlertCondition[]> {
  const open = await db<{ key: string; severity: string }[]>`
    select key, severity from callingagex.staff_alerts where resolved_at is null
    ${scope ? db`and key = any(${db.array(scope)}::text[])` : db``}`;
  const openByKey = new Map(open.map((a) => [a.key, a.severity]));
  const rank = { info: 0, warning: 1, critical: 2 } as const;
  const toSend: AlertCondition[] = [];
  for (const a of current) {
    const was = openByKey.get(a.key) as AlertCondition['severity'] | undefined;
    if (!was) {
      await db`
        insert into callingagex.staff_alerts (key, severity, title, body)
        values (${a.key}, ${a.severity}, ${a.title}, ${a.body ?? null})`;
      toSend.push(a);
    } else {
      await db`
        update callingagex.staff_alerts set severity = ${a.severity}, title = ${a.title},
               body = ${a.body ?? null}, last_seen = now()
        where key = ${a.key} and resolved_at is null`;
      if (rank[a.severity] > rank[was]) toSend.push(a);
    }
  }
  const keys = current.map((a) => a.key);
  await db`
    update callingagex.staff_alerts set resolved_at = now()
    where resolved_at is null ${keys.length ? db`and key <> all(${db.array(keys)}::text[])` : db``}
      ${scope ? db`and key = any(${db.array(scope)}::text[])` : db``}`;
  if (toSend.length) {
    await db`
      update callingagex.staff_alerts set notified_at = now()
      where resolved_at is null and key = any(${db.array(toSend.map((a) => a.key))}::text[])`;
  }
  return toSend;
}
