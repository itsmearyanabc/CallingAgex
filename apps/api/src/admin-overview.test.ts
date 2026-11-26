import { randomUUID } from 'node:crypto';
import { withService } from '@agex/db';
import { LEGAL_DOCS } from '@agex/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness, type TestUser } from './test/harness';

const I = '/api/internal';
const aal2 = { aal: 'aal2' as const };

let h: Harness;
let owner: TestUser;
let finance: TestUser;
let support: TestUser;
let orgId: string;
let receipt: string;

beforeAll(async () => {
  h = await startHarness();
  owner = h.authAdmin.add('owner@acme-metrics.test');
  finance = h.authAdmin.add('finance@armedias.test');
  support = h.authAdmin.add('support@armedias.test');
  orgId = (await h.call('POST', `${I}/orgs`, owner, { name: 'Acme Metrics' })).body.organization.id;
  await withService(h.db.app, async (tx) => {
    for (const [u, role] of [
      [finance, 'finance'],
      [support, 'support'],
    ] as const) {
      await tx`insert into callingagex.platform_staff (user_id, role) values (${u.id}, ${role})`;
      await tx`insert into callingagex.profiles (id, email) values (${u.id}, ${u.email}) on conflict do nothing`;
    }
    await tx`update callingagex.platform_settings set company_state_code = '27', company_legal_name = 'ARMEDIAS' where id = 1`;
    await tx`update callingagex.organizations set state_code = '29', gstin = '29ABCDE1234F1Z5', billing_name = 'Acme Pvt Ltd' where id = ${orgId}`;
    const [p] = await tx<{ id: string }[]>`
      insert into callingagex.purchases (org_id, minutes, rate_paise, subtotal_paise, gst_rate_bp,
        gst_paise, total_paise, payment_method, payment_reference, recorded_by)
      values (${orgId}, 1000, 500, 500000, 1800, 90000, 590000, 'upi', 'UTR-77', ${finance.id}) returning id`;
    const [c] = await tx<{ receipt_number: string }[]>`
      select receipt_number from callingagex.confirm_purchase(${p!.id}, ${finance.id})`;
    receipt = c!.receipt_number;
    const [pa] = await tx<{ id: string }[]>`
      insert into callingagex.provider_agents (provider_account_id, external_agent_id)
      select id, 'ov-ext' from callingagex.provider_accounts where provider_code = 'humanawaaz' returning id`;
    const [call] = await tx<{ id: string }[]>`
      insert into callingagex.calls (org_id, provider_account_id, provider_agent_id, provider_call_id, origin,
        to_number, status, duration_seconds, billed_minutes, billing_state, provider_created_at)
      select ${orgId}, provider_account_id, id, ${randomUUID()}, 'orphan', '+919812345678', 'answered', 100, 2,
             'settled', now()
      from callingagex.provider_agents where id = ${pa!.id} returning id`;
    await tx`select callingagex.settle_usage(${orgId}, null, ${call!.id}, 2, 250, ${`usage:${call!.id}`})`;
  });
}, 120_000);

afterAll(async () => {
  await h?.close();
});

describe('admin dashboard', () => {
  it('shows this month’s money, minutes, pool and funnel', async () => {
    const res = await h.call('GET', `${I}/admin/dashboard?period=mtd`, support, undefined, aal2);
    expect(res.status).toBe(200);
    expect(res.body.kpis).toMatchObject({
      purchases: 1,
      revenue_sold_paise: 500000,
      gst_paise: 90000,
      igst_paise: 90000, // buyer in Karnataka, seller in Maharashtra
      minutes_sold: 1000,
      minutes_used: 2,
      revenue_consumed_paise: 1000,
      provider_cost_paise: 500,
      gross_margin_paise: 500,
    });
    expect(res.body.pool).toMatchObject({ liability_minutes: 998, estimate_minutes: null });
    expect(res.body.customers).toMatchObject({ paying: 1, active_paying: 1 });
    expect(res.body.series).toHaveLength(30);
    expect(res.body.funnel).toMatchObject({ org_created: 1, paid: 1 });
    expect(res.body.top_customers[0]).toMatchObject({ name: 'Acme Metrics', minutes: 2 });
    expect((await h.call('GET', `${I}/admin/dashboard`, owner, undefined, aal2)).status).toBe(404);
  });

  it('sidebar counts show work waiting', async () => {
    const res = await h.call('GET', `${I}/admin/nav-counts`, support, undefined, aal2);
    expect(res.body).toMatchObject({ purchase_requests: 0, pending_purchases: 0, support: 0 });
  });
});

describe('command palette search', () => {
  it('finds an org by name, a user by email, a purchase by receipt and a call by number', async () => {
    const find = async (q: string) =>
      (
        await h.call(
          'GET',
          `${I}/admin/search?q=${encodeURIComponent(q)}`,
          support,
          undefined,
          aal2,
        )
      ).body;
    expect((await find('acme met')).orgs.map((o: { id: string }) => o.id)).toEqual([orgId]);
    expect((await find('owner@acme')).users[0].email).toBe(owner.email);
    expect((await find(receipt)).purchases[0].receipt_number).toBe(receipt);
    expect((await find('98123 45678')).calls).toHaveLength(1);
    expect((await h.call('GET', `${I}/admin/search?q=a`, support, undefined, aal2)).status).toBe(
      400,
    );
  });
});

describe('provider pool', () => {
  it('finance records the balance; coverage is computed; support cannot record', async () => {
    expect(
      (await h.call('POST', `${I}/admin/pool/entries`, support, { balance_minutes: 5000 }, aal2))
        .status,
    ).toBe(403);
    const res = await h.call(
      'POST',
      `${I}/admin/pool/entries`,
      finance,
      { balance_minutes: 5000, note: 'From provider console' },
      aal2,
    );
    expect(res.status).toBe(201);
    const pool = await h.call('GET', `${I}/admin/pool`, support, undefined, aal2);
    expect(pool.body.status.estimate_minutes).toBe(5000);
    expect(pool.body.status.coverage).toBeCloseTo(5000 / 998);
    expect(pool.body.entries[0]).toMatchObject({
      balance_minutes: 5000,
      recorded_by_email: finance.email,
    });
  });
});

describe('org notes and tags', () => {
  it('staff add notes and tags (audited); customers never see them', async () => {
    await h.call(
      'POST',
      `${I}/admin/orgs/${orgId}/notes`,
      support,
      { body: 'Called about DLT' },
      aal2,
    );
    await h.call(
      'PUT',
      `${I}/admin/orgs/${orgId}/tags`,
      support,
      { tags: ['VIP', 'pilot', 'vip'] },
      aal2,
    );
    const res = await h.call('GET', `${I}/admin/orgs/${orgId}/notes`, finance, undefined, aal2);
    expect(res.body.tags).toEqual(['vip', 'pilot']);
    expect(res.body.notes[0]).toMatchObject({
      body: 'Called about DLT',
      author_email: support.email,
    });
    const audit = await withService(
      h.db.app,
      (tx) =>
        tx`select action, before, after from callingagex.audit_logs where action = 'org.tags_changed'`,
    );
    expect(audit[0]).toMatchObject({ before: { tags: [] }, after: { tags: ['vip', 'pilot'] } });
    const asCustomer = await h.call('GET', `${I}/orgs/${orgId}`, owner);
    expect(JSON.stringify(asCustomer.body)).not.toMatch(/DLT|pilot/);
  });
});

describe('reports', () => {
  it('the GST register reconciles to confirmed purchases and exports as CSV', async () => {
    const json = await h.call(
      'GET',
      `${I}/admin/reports/gst-register?period=mtd`,
      finance,
      undefined,
      aal2,
    );
    expect(json.body.rows).toEqual([
      expect.objectContaining({
        receipt_number: receipt,
        buyer_name: 'Acme Pvt Ltd',
        buyer_gstin: '29ABCDE1234F1Z5',
        gst_type: 'igst',
        total_paise: '590000',
      }),
    ]);
    const csv = await h.call(
      'GET',
      `${I}/admin/reports/gst-register?period=mtd&format=csv`,
      finance,
      undefined,
      aal2,
    );
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain(`${receipt},`);
    expect(csv.text).toContain('5000.00,0.00,0.00,900.00,5900.00,upi,UTR-77');
    // Support staff don't see financial reports.
    expect(
      (await h.call('GET', `${I}/admin/reports/revenue`, support, undefined, aal2)).status,
    ).toBe(403);
  });

  it('usage, margin, liability and customer reports', async () => {
    const get = async (r: string) =>
      (await h.call('GET', `${I}/admin/reports/${r}?period=30d`, finance, undefined, aal2)).body;
    expect((await get('usage')).rows[0]).toMatchObject({ org_name: 'Acme Metrics', calls: 1 });
    expect((await get('margin')).rows[0]).toMatchObject({
      revenue_paise: 1000,
      provider_cost_paise: 500,
      margin_paise: 500,
    });
    expect((await get('liability')).rows[0]).toMatchObject({ unused_minutes: '998' });
    const customers = await get('customers');
    expect(customers.rows.reduce((n: number, r: { orgs: number }) => n + r.orgs, 0)).toBe(1);
    expect(
      (
        await h.call(
          'GET',
          `${I}/admin/reports/revenue?from=2026-01-10&to=2026-01-01`,
          finance,
          undefined,
          aal2,
        )
      ).status,
    ).toBe(400);
  });
});

describe('legal acceptance', () => {
  it('new users must accept the current documents once', async () => {
    const before = await h.call('GET', `${I}/me`, owner);
    expect(before.body.legal_pending.map((d: { doc: string }) => d.doc)).toEqual([
      'terms',
      'privacy',
      'acceptable_use',
      'refunds',
    ]);
    const res = await h.call('POST', `${I}/me/legal-acceptance`, owner, {
      docs: ['terms', 'privacy', 'acceptable_use', 'refunds'],
    });
    expect(res.status).toBe(200);
    expect((await h.call('GET', `${I}/me`, owner)).body.legal_pending).toEqual([]);
    const [row] = await withService(
      h.db.app,
      (tx) =>
        tx`select version from callingagex.terms_acceptances where user_id = ${owner.id} and doc = 'terms'`,
    );
    expect(row!.version).toBe(LEGAL_DOCS.terms.version);
  });
});
