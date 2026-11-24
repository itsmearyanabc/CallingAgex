import { settleGatewayPayment, type Sql } from '@agex/db';
import type { RazorpayClient } from '@agex/providers';
import type { JobLogger } from './jobs';

/**
 * Safety net for online payments: asks Razorpay about checkouts that are still open (in case both
 * the browser callback and the webhook were lost), settles captured ones, captures authorized
 * ones, and expires checkouts abandoned for 3 days.
 */
export async function reconcilePayments(
  sql: Sql,
  client: RazorpayClient | null,
  log: JobLogger,
): Promise<number> {
  const expired = await sql`
    update callingagex.payment_orders set status = 'expired'
    where status = 'created' and created_at < now() - interval '3 days' returning id`;
  if (!client) return 0;
  const open = await sql<{ gateway_order_id: string; total_paise: string }[]>`
    select gateway_order_id, total_paise from callingagex.payment_orders
    where status = 'created' and gateway_order_id is not null
      and created_at < now() - interval '10 minutes'
    order by created_at limit 100`;
  let settled = 0;
  for (const o of open) {
    try {
      const payments = await client.orderPayments(o.gateway_order_id);
      let captured = payments.find((p) => p.status === 'captured');
      const authorized = payments.find((p) => p.status === 'authorized');
      if (!captured && authorized && authorized.amount === Number(o.total_paise)) {
        captured = await client.capturePayment(authorized.id, authorized.amount);
      }
      if (captured) {
        const result = await settleGatewayPayment(sql, o.gateway_order_id, captured);
        if (result.outcome === 'paid' && !result.alreadyPaid) settled += 1;
      }
    } catch (err) {
      log.error({ err, order: o.gateway_order_id }, 'payment reconciliation failed for an order');
    }
  }
  if (settled || expired.length)
    log.info({ settled, expired: expired.length }, 'payments reconciled');
  return settled;
}
