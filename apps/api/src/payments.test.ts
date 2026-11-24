import { createHmac } from 'node:crypto';
import { withService } from '@agex/db';
import { createRazorpay } from '@agex/providers';
import { startFakeRazorpay, type FakeRazorpay } from '@agex/providers/fake-razorpay';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness, type TestUser } from './test/harness';

const I = '/api/internal';
const aal2 = { aal: 'aal2' as const };
const WEBHOOK_SECRET = 'whk_test_secret_123';

let h: Harness;
let rzp: FakeRazorpay;
let owner: TestUser;
let stranger: TestUser;
let finance: TestUser;
let orgId: string;
let planId: string;

async function wallet() {
  const [w] = await withService(
    h.db.app,
    (tx) => tx`select available_minutes from callingagex.wallets where org_id = ${orgId}`,
  );
  return w!.available_minutes as number;
}

async function startCheckout() {
  const res = await h.call('POST', `${I}/orgs/${orgId}/payments/orders`, owner, {
    plan_id: planId,
  });
  expect(res.status).toBe(201);
  return res.body as {
    payment_order_id: string;
    checkout: { order_id: string; amount: number; key: string };
  };
}

async function webhook(event: string, payment: unknown, eventId: string, secret = WEBHOOK_SECRET) {
  const body = JSON.stringify({ event, payload: { payment: { entity: payment } } });
  return h.app.inject({
    method: 'POST',
    url: '/api/webhooks/razorpay',
    headers: {
      'content-type': 'application/json',
      'x-razorpay-signature': createHmac('sha256', secret).update(body).digest('hex'),
      'x-razorpay-event-id': eventId,
    },
    payload: body,
  });
}

beforeAll(async () => {
  rzp = await startFakeRazorpay();
  h = await startHarness({
    razorpay: {
      client: createRazorpay({ keyId: rzp.keyId, keySecret: rzp.keySecret, baseUrl: rzp.url }),
      keySecret: rzp.keySecret,
      webhookSecret: WEBHOOK_SECRET,
    },
  });
  owner = h.authAdmin.add('owner@pay.test');
  stranger = h.authAdmin.add('stranger@else.test');
  finance = h.authAdmin.add('finance@armedias.test');
  orgId = (await h.call('POST', `${I}/orgs`, owner, { name: 'Pay Co' })).body.organization.id;
  await h.call('POST', `${I}/orgs`, stranger, { name: 'Else' });
  await withService(h.db.app, async (tx) => {
    await tx`insert into callingagex.platform_staff (user_id, role) values (${finance.id}, 'finance')`;
    await tx`insert into callingagex.profiles (id, email) values (${finance.id}, ${finance.email}) on conflict do nothing`;
    await tx`update callingagex.platform_settings set company_state_code = '27', company_legal_name = 'ARMEDIAS' where id = 1`;
    const [p] = await tx<{ id: string }[]>`
      insert into callingagex.plans (code, name, minutes, rate_paise, visibility, is_active)
      values ('starter', 'Starter', 1000, 500, 'public', true) returning id`;
    planId = p!.id;
  });
}, 120_000);

afterAll(async () => {
  await h?.close();
  await rzp?.close();
});

describe('online payments', () => {
  it('needs the business state first (it decides GST on the receipt)', async () => {
    const res = await h.call('POST', `${I}/orgs/${orgId}/payments/orders`, owner, {
      plan_id: planId,
    });
    expect(res.status).toBe(409);
    await withService(
      h.db.app,
      (tx) => tx`update callingagex.organizations set state_code = '27' where id = ${orgId}`,
    );
    const config = await h.call('GET', `${I}/orgs/${orgId}/payments/config`, owner);
    expect(config.body).toEqual({ enabled: true, key_id: rzp.keyId });
  });

  it('the amount comes from the plan in our database (₹5,000 + ₹900 GST)', async () => {
    const { checkout } = await startCheckout();
    expect(checkout.amount).toBe(590_000);
    expect(rzp.orders.get(checkout.order_id)!.amount).toBe(590_000);
    // Extra fields (like a cheaper amount) are rejected outright.
    const tampered = await h.call('POST', `${I}/orgs/${orgId}/payments/orders`, owner, {
      plan_id: planId,
      amount: 100,
    });
    expect(tampered.status).toBe(400);
    expect(
      (await h.call('POST', `${I}/orgs/${orgId}/payments/orders`, stranger, { plan_id: planId }))
        .status,
    ).toBe(404);
  });

  it('checkout callback + webhook for the same payment credit the minutes exactly once', async () => {
    const { checkout, payment_order_id } = await startCheckout();
    const before = await wallet();
    const paid = rzp.pay(checkout.order_id);
    const verify = await h.call('POST', `${I}/orgs/${orgId}/payments/verify`, owner, {
      razorpay_order_id: paid.razorpay_order_id,
      razorpay_payment_id: paid.razorpay_payment_id,
      razorpay_signature: paid.razorpay_signature,
    });
    expect(verify.body.status).toBe('paid');
    expect(verify.body.receipt_number).toMatch(/\//);
    expect(await wallet()).toBe(before + 1000);

    // The webhook arrives later (twice): no double credit.
    const w1 = await webhook('payment.captured', paid.payment, 'evt_1');
    const w2 = await webhook('payment.captured', paid.payment, 'evt_1');
    const w3 = await webhook('order.paid', paid.payment, 'evt_2');
    expect([w1.statusCode, w2.statusCode, w3.statusCode]).toEqual([200, 200, 200]);
    expect(w2.json()).toMatchObject({ duplicate: true });
    expect(await wallet()).toBe(before + 1000);

    const status = await h.call(
      'GET',
      `${I}/orgs/${orgId}/payments/orders/${payment_order_id}`,
      owner,
    );
    expect(status.body.order).toMatchObject({ status: 'paid', minutes: 1000 });
    const [purchase] = await withService(
      h.db.app,
      (
        tx,
      ) => tx`select status, payment_method, payment_reference, gst_type, total_paise from callingagex.purchases
                 where payment_reference = ${paid.razorpay_payment_id}`,
    );
    expect(purchase).toEqual({
      status: 'confirmed',
      payment_method: 'gateway',
      payment_reference: paid.razorpay_payment_id,
      gst_type: 'cgst_sgst',
      total_paise: '590000',
    });
    const invariants = await withService(
      h.db.app,
      (tx) => tx`select * from callingagex.check_wallet_invariants()`,
    );
    expect(invariants).toEqual([]);
  });

  it('a webhook alone credits the payment (browser closed before the callback)', async () => {
    const { checkout } = await startCheckout();
    const before = await wallet();
    const paid = rzp.pay(checkout.order_id);
    expect((await webhook('payment.captured', paid.payment, 'evt_3')).statusCode).toBe(200);
    expect(await wallet()).toBe(before + 1000);
  });

  it('forged callbacks and webhooks are rejected', async () => {
    const { checkout } = await startCheckout();
    const paid = rzp.pay(checkout.order_id);
    const before = await wallet();
    const forged = await h.call('POST', `${I}/orgs/${orgId}/payments/verify`, owner, {
      razorpay_order_id: paid.razorpay_order_id,
      razorpay_payment_id: paid.razorpay_payment_id,
      razorpay_signature: 'a'.repeat(64),
    });
    expect(forged.status).toBe(400);
    const badHook = await webhook('payment.captured', paid.payment, 'evt_4', 'wrong-secret');
    expect(badHook.statusCode).toBe(400);
    expect(await wallet()).toBe(before);
  });

  it('a payment for the wrong amount is held for review, not credited', async () => {
    const { checkout, payment_order_id } = await startCheckout();
    const before = await wallet();
    const paid = rzp.pay(checkout.order_id, { amount: 100 });
    await webhook('payment.captured', paid.payment, 'evt_5');
    expect(await wallet()).toBe(before);
    const status = await h.call(
      'GET',
      `${I}/orgs/${orgId}/payments/orders/${payment_order_id}`,
      owner,
    );
    expect(status.body.order.status).toBe('review');
    const alerts = await h.call('GET', `${I}/admin/alerts/preview`, finance, undefined, aal2);
    expect(alerts.body.conditions.map((c: { key: string }) => c.key)).toContain('payments_review');
  });

  it('an authorized (not yet captured) payment is captured, then credited', async () => {
    const { checkout } = await startCheckout();
    const before = await wallet();
    const paid = rzp.pay(checkout.order_id, { status: 'authorized' });
    const verify = await h.call('POST', `${I}/orgs/${orgId}/payments/verify`, owner, {
      razorpay_order_id: paid.razorpay_order_id,
      razorpay_payment_id: paid.razorpay_payment_id,
      razorpay_signature: paid.razorpay_signature,
    });
    expect(verify.body.status).toBe('paid');
    expect(rzp.payments.get(paid.razorpay_payment_id)!.status).toBe('captured');
    expect(await wallet()).toBe(before + 1000);
  });

  it('staff refund an unused online payment: minutes removed and money returned', async () => {
    const list = await h.call('GET', `${I}/admin/payments?status=paid`, finance, undefined, aal2);
    const target = list.body.payments[0];
    const before = await wallet();
    const res = await h.call(
      'POST',
      `${I}/admin/payments/${target.id}/refund`,
      finance,
      { reason: 'Customer changed their mind' },
      aal2,
    );
    expect(res.body).toMatchObject({ refunded: true });
    expect(await wallet()).toBe(before - 1000);
    expect(rzp.refunds.at(-1)).toMatchObject({ amount: 590_000, status: 'processed' });
    const after = await h.call(
      'GET',
      `${I}/admin/payments?status=refunded`,
      finance,
      undefined,
      aal2,
    );
    expect(after.body.payments[0]).toMatchObject({ id: target.id, purchase_status: 'void' });
    expect(
      (
        await h.call(
          'POST',
          `${I}/admin/payments/${target.id}/refund`,
          finance,
          { reason: 'Again please' },
          aal2,
        )
      ).status,
    ).toBe(409);
  });
});
