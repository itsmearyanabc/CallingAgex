import { randomUUID } from 'node:crypto';
import { withService } from '@agex/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness, type TestUser } from './test/harness';

const I = '/api/internal';
const aal2 = { aal: 'aal2' as const };

let h: Harness;
let owner: TestUser;
let viewer: TestUser;
let other: TestUser;
let root: TestUser;
let finance: TestUser;
let support: TestUser;
let orgId: string;
let otherOrgId: string;
let planId: string;

beforeAll(async () => {
  h = await startHarness();
  owner = h.authAdmin.add('owner@buyer.test');
  viewer = h.authAdmin.add('viewer@buyer.test');
  other = h.authAdmin.add('other@elsewhere.test');
  root = h.authAdmin.add('root@armedias.test');
  finance = h.authAdmin.add('finance@armedias.test');
  support = h.authAdmin.add('support@armedias.test');
  await withService(h.db.app, async (tx) => {
    await tx`insert into callingagex.platform_staff (user_id, role) values
      (${root.id}, 'super_admin'), (${finance.id}, 'finance'), (${support.id}, 'support')`;
    await tx`insert into callingagex.profiles (id, email) values
      (${root.id}, ${root.email}), (${finance.id}, ${finance.email}), (${support.id}, ${support.email})`;
  });
  orgId = (await h.call('POST', `${I}/orgs`, owner, { name: 'Buyer Co' })).body.organization.id;
  otherOrgId = (await h.call('POST', `${I}/orgs`, other, { name: 'Elsewhere Ltd' })).body
    .organization.id;
  const invite = await h.call('POST', `${I}/orgs/${orgId}/invitations`, owner, {
    email: viewer.email,
    role: 'viewer',
  });
  await h.call('POST', `${I}/invitations/accept`, viewer, {
    token: invite.body.invite_url.split('/').pop(),
  });
}, 120_000);

afterAll(async () => {
  await h?.close();
});

describe('plans', () => {
  it('admins create plans; prices include 18% GST', async () => {
    const bySupport = await h.call(
      'POST',
      `${I}/admin/plans`,
      support,
      { code: 'x', name: 'X', minutes: 1, rate_paise: 500 },
      aal2,
    );
    expect(bySupport.status).toBe(403);

    const res = await h.call(
      'POST',
      `${I}/admin/plans`,
      root,
      {
        code: 'growth-1000',
        name: 'Growth',
        minutes: 1000,
        rate_paise: 500,
        badge: 'Popular',
        features: { max_agents: 3 },
      },
      aal2,
    );
    expect(res.status).toBe(201);
    expect(res.body.plan).toMatchObject({
      code: 'growth-1000',
      subtotal_paise: 500000,
      gst_paise: 90000,
      total_paise: 590000,
    });
    planId = res.body.plan.id;
    await h.call(
      'POST',
      `${I}/admin/plans`,
      root,
      { code: 'hidden-deal', name: 'Deal', minutes: 5000, rate_paise: 450, visibility: 'hidden' },
      aal2,
    );
  });

  it('public pricing needs no sign-in and hides private plans', async () => {
    const res = await h.call('GET', `${I}/plans/public`);
    expect(res.status).toBe(200);
    expect(res.body.plans.map((p: { code: string }) => p.code)).toEqual(['growth-1000']);
    const forCustomer = await h.call('GET', `${I}/orgs/${orgId}/plans`, viewer);
    expect(forCustomer.body.plans).toHaveLength(1);
  });
});

describe('buying minutes (offline payment)', () => {
  let requestId: string;
  let purchaseId: string;

  it('owners request a plan and see where to pay; double-clicks do not duplicate', async () => {
    await h.call(
      'PATCH',
      `${I}/admin/platform-settings`,
      root,
      { bank_details: { upi: 'armedias@upi' }, company_legal_name: 'ARMEDIAS' },
      aal2,
    );
    const res = await h.call('POST', `${I}/orgs/${orgId}/purchase-requests`, owner, {
      plan_id: planId,
      note: 'Paying by UPI',
    });
    expect(res.status).toBe(201);
    expect(res.body.request.quote).toMatchObject({ minutes: 1000, total_paise: 590000 });
    expect(res.body.payment.bank_details).toEqual({ upi: 'armedias@upi' });
    requestId = res.body.request.id;

    const again = await h.call('POST', `${I}/orgs/${orgId}/purchase-requests`, owner, {
      plan_id: planId,
    });
    expect(again.status).toBe(200);
    expect(again.body.request.id).toBe(requestId);
  });

  it('viewers cannot request purchases or read the statement', async () => {
    expect(
      (await h.call('POST', `${I}/orgs/${orgId}/purchase-requests`, viewer, { plan_id: planId }))
        .status,
    ).toBe(403);
    expect((await h.call('GET', `${I}/orgs/${orgId}/ledger`, viewer)).status).toBe(403);
    const wallet = await h.call('GET', `${I}/orgs/${orgId}/wallet`, viewer);
    expect(wallet.body.wallet.available_minutes).toBe(0);
  });

  it('staff see the request and record the payment', async () => {
    const queue = await h.call('GET', `${I}/admin/purchase-requests`, support, undefined, aal2);
    expect(queue.body.requests.map((r: { id: string }) => r.id)).toContain(requestId);

    expect(
      (
        await h.call(
          'POST',
          `${I}/admin/purchases`,
          support,
          { org_id: orgId, purchase_request_id: requestId, payment_method: 'upi' },
          aal2,
        )
      ).status,
    ).toBe(403);

    const res = await h.call(
      'POST',
      `${I}/admin/purchases`,
      finance,
      {
        org_id: orgId,
        purchase_request_id: requestId,
        payment_method: 'upi',
        payment_reference: 'UTR998877',
        paid_at: new Date().toISOString(),
      },
      aal2,
    );
    expect(res.status).toBe(201);
    expect(res.body.purchase).toMatchObject({
      status: 'pending',
      minutes: 1000,
      total_paise: '590000',
    });
    purchaseId = res.body.purchase.id;

    const dup = await h.call(
      'POST',
      `${I}/admin/purchases`,
      finance,
      { org_id: orgId, plan_id: planId, payment_method: 'upi', payment_reference: 'utr998877' },
      aal2,
    );
    expect(dup.status).toBe(409);
  });

  it('confirming needs both states set (for the GST split)', async () => {
    const res = await h.call(
      'POST',
      `${I}/admin/purchases/${purchaseId}/confirm`,
      finance,
      undefined,
      aal2,
    );
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/state/);
    await h.call('PATCH', `${I}/orgs/${orgId}`, owner, { state_code: '27' });
    await h.call('PATCH', `${I}/admin/platform-settings`, root, { company_state_code: '27' }, aal2);
  });

  it('confirmation credits 1,000 minutes once and issues a receipt', async () => {
    const res = await h.call(
      'POST',
      `${I}/admin/purchases/${purchaseId}/confirm`,
      finance,
      undefined,
      aal2,
    );
    expect(res.status).toBe(200);
    expect(res.body.purchase).toMatchObject({
      status: 'confirmed',
      gst_type: 'cgst_sgst',
      cgst_paise: '45000',
    });
    expect(res.body.purchase.receipt_number).toMatch(/^AGX\/\d{4}-\d{2}\/00001$/);

    const again = await h.call(
      'POST',
      `${I}/admin/purchases/${purchaseId}/confirm`,
      finance,
      undefined,
      aal2,
    );
    expect(again.body.already_confirmed).toBe(true);

    const wallet = await h.call('GET', `${I}/orgs/${orgId}/wallet`, owner);
    expect(wallet.body.wallet.available_minutes).toBe(1000);
    const requests = await h.call('GET', `${I}/orgs/${orgId}/purchase-requests`, owner);
    expect(requests.body.requests[0].status).toBe('fulfilled');
    const ledger = await h.call('GET', `${I}/orgs/${orgId}/ledger`, owner);
    expect(ledger.body.items[0]).toMatchObject({
      entry_type: 'purchase_credit',
      label: 'Minutes purchased',
      available_after: 1000,
    });
  });

  it('customers download their receipt PDF; other organizations cannot', async () => {
    const list = await h.call('GET', `${I}/orgs/${orgId}/purchases`, owner);
    expect(list.body.purchases).toHaveLength(1);
    const res = await h.app.inject({
      method: 'GET',
      url: `${I}/orgs/${orgId}/purchases/${purchaseId}/receipt`,
      headers: { authorization: `Bearer ${await h.token(owner)}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect(
      (await h.call('GET', `${I}/orgs/${otherOrgId}/purchases/${purchaseId}/receipt`, other))
        .status,
    ).toBe(404);
  });
});

describe('adjustments, voids and reports', () => {
  it('adjustments need a reason, the right role and an idempotency key', async () => {
    const url = `${I}/admin/orgs/${orgId}/adjustments`;
    const send = async (user: TestUser, body: unknown, key?: string) => {
      const res = await h.app.inject({
        method: 'POST',
        url,
        headers: {
          authorization: `Bearer ${await h.token(user, aal2)}`,
          ...(key ? { 'idempotency-key': key } : {}),
        },
        payload: body as object,
      });
      return { status: res.statusCode, body: res.json() };
    };
    expect((await send(finance, { minutes: 50, reason: 'Welcome bonus' })).status).toBe(400);
    expect(
      (await send(support, { minutes: 50, reason: 'Welcome bonus' }, randomUUID())).status,
    ).toBe(403);
    const key = randomUUID();
    const first = await send(finance, { minutes: 50, reason: 'Welcome bonus' }, key);
    expect(first.body.wallet.available_minutes).toBe(1050);
    const retry = await send(finance, { minutes: 50, reason: 'Welcome bonus' }, key);
    expect(retry.body).toMatchObject({ duplicate: true, wallet: { available_minutes: 1050 } });
    const tooMuch = await send(finance, { minutes: -5000, reason: 'Mistake' }, randomUUID());
    expect(tooMuch.status).toBe(402);
  });

  it('a confirmed, unused purchase can be voided with a reason', async () => {
    const created = await h.call(
      'POST',
      `${I}/admin/purchases`,
      finance,
      {
        org_id: orgId,
        minutes: 200,
        rate_paise: 450,
        payment_method: 'bank_transfer',
        payment_reference: 'NEFT-1',
      },
      aal2,
    );
    expect(created.body.purchase).toMatchObject({
      subtotal_paise: '90000',
      gst_paise: '16200',
      total_paise: '106200',
    });
    const id = created.body.purchase.id;
    await h.call('POST', `${I}/admin/purchases/${id}/confirm`, root, undefined, aal2);
    expect(
      (await h.call('GET', `${I}/orgs/${orgId}/wallet`, owner)).body.wallet.available_minutes,
    ).toBe(1250);
    expect(
      (await h.call('POST', `${I}/admin/purchases/${id}/void`, finance, {}, aal2)).status,
    ).toBe(400);
    const voided = await h.call(
      'POST',
      `${I}/admin/purchases/${id}/void`,
      finance,
      { reason: 'Payment reversed by bank' },
      aal2,
    );
    expect(voided.body.purchase.status).toBe('void');
    expect(
      (await h.call('GET', `${I}/orgs/${orgId}/wallet`, owner)).body.wallet.available_minutes,
    ).toBe(1050);
  });

  it('the summary adds up and wallet invariants hold', async () => {
    const summary = await h.call('GET', `${I}/admin/billing/summary`, support, undefined, aal2);
    expect(summary.body).toMatchObject({
      purchases: 1,
      minutes_sold: 1000,
      revenue_sold_paise: 500000,
      gst_paise: 90000,
      cgst_paise: 45000,
      sgst_paise: 45000,
      gross_receipts_paise: 590000,
      minutes_granted: 50,
      unused_minutes: 1050,
      open_requests: 0,
      pending_purchases: 0,
    });
    const inv = await h.call('GET', `${I}/admin/billing/invariants`, support, undefined, aal2);
    expect(inv.body).toEqual({ ok: true, problems: [] });
    const detail = await h.call(
      'GET',
      `${I}/admin/orgs/${orgId}/billing`,
      support,
      undefined,
      aal2,
    );
    expect(detail.body.wallet.available_minutes).toBe(1050);
    expect(detail.body.ledger.length).toBeGreaterThan(2);
  });
});
