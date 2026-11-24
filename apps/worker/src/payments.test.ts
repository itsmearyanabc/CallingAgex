import { randomUUID } from 'node:crypto';
import { startTestDatabase, type TestDatabase } from '@agex/db/testing';
import { createRazorpay } from '@agex/providers';
import { startFakeRazorpay, type FakeRazorpay } from '@agex/providers/fake-razorpay';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { reconcilePayments } from './payments';

let db: TestDatabase;
let rzp: FakeRazorpay;
const log = { info: vi.fn(), error: vi.fn() };
let orgId: string;
let planId: string;

beforeAll(async () => {
  db = await startTestDatabase();
  rzp = await startFakeRazorpay();
  await db.app`update callingagex.platform_settings set company_state_code = '27' where id = 1`;
  const [o] = await db.app<{ id: string }[]>`
    insert into callingagex.organizations (name, slug, created_by, state_code)
    values ('Recon', ${'recon-' + randomUUID().slice(0, 8)}, ${randomUUID()}, '29') returning id`;
  orgId = o!.id;
  const [p] = await db.app<{ id: string }[]>`
    insert into callingagex.plans (code, name, minutes, rate_paise) values ('recon', 'Recon', 100, 500) returning id`;
  planId = p!.id;
}, 120_000);

afterAll(async () => {
  await rzp?.close();
  await db?.stop();
});

async function openOrder(ageMinutes: number) {
  const client = createRazorpay({ keyId: rzp.keyId, keySecret: rzp.keySecret, baseUrl: rzp.url });
  const order = await client.createOrder({ amount: 59_000, receipt: randomUUID().slice(0, 30) });
  await db.app`
    insert into callingagex.payment_orders (org_id, plan_id, plan_snapshot, minutes, rate_paise, subtotal_paise,
      gst_rate_bp, gst_paise, total_paise, gateway_order_id, created_by, created_at)
    values (${orgId}, ${planId}, '{"name":"Recon"}'::jsonb, 100, 500, 50000, 1800, 9000, 59000, ${order.id},
            ${randomUUID()}, now() - make_interval(mins => ${ageMinutes}))`;
  return { client, orderId: order.id };
}

describe('payment reconciliation', () => {
  it('settles paid orders whose callback and webhook were lost; expires abandoned ones', async () => {
    const { client, orderId } = await openOrder(30);
    rzp.pay(orderId);
    const { orderId: abandoned } = await openOrder(60 * 24 * 4);
    expect(await reconcilePayments(db.app, client, log)).toBe(1);
    const rows = await db.app`
      select gateway_order_id, status from callingagex.payment_orders order by created_at`;
    expect(rows).toEqual([
      { gateway_order_id: abandoned, status: 'expired' },
      { gateway_order_id: orderId, status: 'paid' },
    ]);
    const [w] =
      await db.app`select available_minutes from callingagex.wallets where org_id = ${orgId}`;
    expect(w!.available_minutes).toBe(100);
    // Running again changes nothing.
    expect(await reconcilePayments(db.app, client, log)).toBe(0);
  });
});
