import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  evaluateAlerts,
  istToday,
  periodDates,
  platformKpis,
  poolStatus,
  syncAlerts,
  withService,
} from './index';
import { startTestDatabase, type TestDatabase } from './testing';

/** Admin KPIs must equal plain reference queries over the same data (design §7.3 acceptance). */

let db: TestDatabase;
const staff = randomUUID();
let orgId: string;
let paId: string;

beforeAll(async () => {
  db = await startTestDatabase();
  await withService(db.app, async (tx) => {
    const [o] = await tx<{ id: string }[]>`
      insert into callingagex.organizations (name, slug, created_by, state_code)
      values ('Metrics', ${'m-' + randomUUID().slice(0, 8)}, ${staff}, '27') returning id`;
    orgId = o!.id;
    await tx`insert into callingagex.org_settings (org_id) values (${orgId})`;
    await tx`update callingagex.platform_settings set company_state_code = '27' where id = 1`;
    await tx`insert into callingagex.profiles (id, email) values (${staff}, 'staff@metrics.test')`;
    const [pa] = await tx<{ id: string }[]>`
      insert into callingagex.provider_agents (provider_account_id, external_agent_id)
      select id, 'metrics-ext' from callingagex.provider_accounts where provider_code = 'humanawaaz' returning id`;
    paId = pa!.id;
    // A confirmed purchase of 1,000 minutes (₹5,000 + ₹900 GST).
    const [p] = await tx<{ id: string }[]>`
      insert into callingagex.purchases (org_id, minutes, rate_paise, subtotal_paise, gst_rate_bp,
        gst_paise, total_paise, payment_method, recorded_by)
      values (${orgId}, 1000, 500, 500000, 1800, 90000, 590000, 'upi', ${staff}) returning id`;
    await tx`select * from callingagex.confirm_purchase(${p!.id}, ${staff})`;
    // Two billed calls (3 + 2 min) and one internal test call (1 min of provider cost).
    for (const [billed, duration, state] of [
      [3, 150, 'settled'],
      [2, 70, 'settled'],
      [0, 40, 'internal'],
    ] as const) {
      const [c] = await tx<{ id: string }[]>`
        insert into callingagex.calls (org_id, provider_account_id, provider_agent_id, provider_call_id, origin,
          to_number, status, duration_seconds, billed_minutes, billing_state, provider_created_at)
        select ${orgId}, provider_account_id, id, ${randomUUID()}, 'orphan', '+919800000000', 'answered',
               ${duration}, ${billed}, ${state}, now()
        from callingagex.provider_agents where id = ${paId} returning id`;
      if (billed) {
        await tx`select callingagex.settle_usage(${orgId}, null, ${c!.id}, ${billed}, 250, ${`usage:${c!.id}`})`;
      }
    }
    await tx`
      insert into callingagex.calls (org_id, provider_account_id, provider_agent_id, provider_call_id, origin,
        to_number, status, billing_state, provider_created_at)
      select ${orgId}, provider_account_id, id, ${randomUUID()}, 'orphan', '+919800000001', 'no_answer',
             'not_billable', now()
      from callingagex.provider_agents where id = ${paId}`;
  });
}, 120_000);

afterAll(async () => {
  await db?.stop();
});

describe('platform KPIs', () => {
  it('match reference queries over the source tables', async () => {
    const today = istToday();
    const k = await platformKpis(db.app, today, today);
    const [ref] = await db.app<Record<string, string>[]>`
      select (select sum(subtotal_paise) from callingagex.purchases where status = 'confirmed') as sold,
             (select sum(gst_paise) from callingagex.purchases where status = 'confirmed') as gst,
             (select sum(revenue_paise) from callingagex.ledger_entries where entry_type = 'usage') as consumed,
             (select sum(cost_paise) from callingagex.ledger_entries) as cost`;
    expect(k).toMatchObject({
      purchases: 1,
      revenue_sold_paise: Number(ref!.sold),
      gst_paise: Number(ref!.gst),
      cgst_paise: 45000,
      sgst_paise: 45000,
      minutes_sold: 1000,
      minutes_used: 5,
      revenue_consumed_paise: Number(ref!.consumed),
      internal_minutes: 1,
      calls_attempted: 4,
      calls_answered: 3,
      signups: 1,
      new_orgs: 1,
      new_paying_orgs: 1,
    });
    expect(k.revenue_consumed_paise).toBe(5 * 500);
    // Provider cost = customer usage (5 × ₹2.50) + the internal call at the default
    // (voice engine) account's estimated cost (1 × ₹2.00).
    expect(k.provider_cost_paise).toBe(Number(ref!.cost) + 200);
    expect(k.gross_margin_paise).toBe(2500 - 1450);
    expect(k.answer_rate).toBeCloseTo(0.75);
  });

  it('an earlier period is empty', async () => {
    const k = await platformKpis(db.app, '2026-01-01', '2026-01-31');
    expect(k.purchases).toBe(0);
    expect(k.calls_attempted).toBe(0);
  });

  it('named periods use India dates', () => {
    const at = new Date('2026-03-01T20:00:00Z'); // 2 March, 01:30 IST
    expect(periodDates('today', at)).toEqual({ from: '2026-03-02', to: '2026-03-02' });
    expect(periodDates('mtd', at)).toEqual({ from: '2026-03-01', to: '2026-03-02' });
    expect(periodDates('last_month', at)).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(periodDates('7d', at)).toEqual({ from: '2026-02-24', to: '2026-03-02' });
  });
});

describe('provider pool and alerts', () => {
  it('without a recorded balance, the pool is unknown and staff are warned', async () => {
    const pool = await poolStatus(db.app);
    expect(pool).toMatchObject({
      last_entry: null,
      estimate_minutes: null,
      liability_minutes: 995,
    });
    const alerts = await evaluateAlerts(db.app);
    expect(alerts.map((a) => a.key)).toEqual(
      expect.arrayContaining(['pool_unknown', 'worker_stale']),
    );
  });

  it('coverage below 1.2× warns and below 1× is critical; alerts open once and resolve', async () => {
    await db.app`
      insert into callingagex.provider_pool_entries (provider_account_id, balance_minutes, recorded_by)
      select id, 1100, ${staff} from callingagex.provider_accounts where is_default`;
    let pool = await poolStatus(db.app);
    expect(pool.estimate_minutes).toBe(1100);
    expect(pool.coverage).toBeCloseTo(1100 / 995);

    const first = await syncAlerts(db.app, await evaluateAlerts(db.app));
    expect(first.find((a) => a.key === 'pool_coverage')?.severity).toBe('warning');
    // Same condition again: nothing new to send.
    expect(
      (await syncAlerts(db.app, await evaluateAlerts(db.app))).map((a) => a.key),
    ).not.toContain('pool_coverage');

    await db.app`
      insert into callingagex.provider_pool_entries (provider_account_id, balance_minutes, recorded_by)
      select id, 500, ${staff} from callingagex.provider_accounts where is_default`;
    const escalated = await syncAlerts(db.app, await evaluateAlerts(db.app));
    expect(escalated.find((a) => a.key === 'pool_coverage')?.severity).toBe('critical');

    await db.app`
      insert into callingagex.provider_pool_entries (provider_account_id, balance_minutes, recorded_by)
      select id, 5000, ${staff} from callingagex.provider_accounts where is_default`;
    pool = await poolStatus(db.app);
    expect(pool.coverage).toBeGreaterThan(5);
    await syncAlerts(db.app, await evaluateAlerts(db.app));
    const open = await db.app`
      select key from callingagex.staff_alerts where resolved_at is null and key = 'pool_coverage'`;
    expect(open).toHaveLength(0);
  });

  it('a scoped sync only touches its own keys', async () => {
    const before = await db.app<{ n: number }[]>`
      select count(*)::int as n from callingagex.staff_alerts where resolved_at is null`;
    await syncAlerts(db.app, [], ['worker_stale']);
    const after = await db.app<{ key: string }[]>`
      select key from callingagex.staff_alerts where resolved_at is null`;
    expect(after.map((a) => a.key)).not.toContain('worker_stale');
    expect(after.length).toBe(before[0]!.n - 1);
  });
});
