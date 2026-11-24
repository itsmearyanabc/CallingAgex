import type { Sql } from './index';
import { notify } from './notify';

/** Purchases confirmed by the payment gateway are recorded with this system actor id. */
export const GATEWAY_ACTOR = '00000000-0000-0000-0000-000000000000';

export interface GatewayPaymentFacts {
  id: string;
  amount: number;
  currency: string;
  status: string;
  method?: string | null;
}

export type SettleResult =
  | { outcome: 'paid'; purchaseId: string; receiptNumber: string | null; alreadyPaid: boolean }
  | { outcome: 'not_captured' }
  | { outcome: 'review'; reason: string }
  | { outcome: 'unknown_order' };

/**
 * Turns a captured gateway payment into a confirmed purchase (minutes credited, GST receipt
 * numbered) exactly once. Safe to call from the checkout callback, the webhook and the nightly
 * reconciliation at the same time: the order row is locked and the payment id is unique.
 * The payment facts must come from the gateway itself (signed webhook or its API), never the browser.
 */
export async function settleGatewayPayment(
  sql: Sql,
  gatewayOrderId: string,
  payment: GatewayPaymentFacts,
): Promise<SettleResult> {
  const result = await sql.begin(async (tx): Promise<SettleResult> => {
    const [order] = await tx<
      {
        id: string;
        org_id: string;
        status: string;
        purchase_id: string | null;
        total_paise: string;
        minutes: number;
        rate_paise: number;
        subtotal_paise: string;
        gst_rate_bp: number;
        gst_paise: string;
        plan_id: string;
        plan_snapshot: unknown;
        created_by: string;
      }[]
    >`select * from callingagex.payment_orders where gateway_order_id = ${gatewayOrderId} for update`;
    if (!order) return { outcome: 'unknown_order' };
    if (order.status === 'paid' || order.status === 'refunded') {
      const [p] = await tx<{ receipt_number: string | null }[]>`
        select receipt_number from callingagex.purchases where id = ${order.purchase_id}`;
      return {
        outcome: 'paid',
        purchaseId: order.purchase_id!,
        receiptNumber: p?.receipt_number ?? null,
        alreadyPaid: true,
      };
    }
    if (payment.status !== 'captured') return { outcome: 'not_captured' };

    if (payment.currency !== 'INR' || payment.amount !== Number(order.total_paise)) {
      const reason = `Paid ${payment.amount} ${payment.currency}, expected ${order.total_paise} INR`;
      await tx`update callingagex.payment_orders set status = 'review', gateway_payment_id = ${payment.id},
               last_error = ${reason} where id = ${order.id}`;
      return { outcome: 'review', reason };
    }

    const [purchase] = await tx<{ id: string }[]>`
      insert into callingagex.purchases (org_id, plan_id, plan_snapshot, minutes, rate_paise, subtotal_paise,
        gst_rate_bp, gst_paise, total_paise, payment_method, payment_reference, paid_at, note, recorded_by)
      values (${order.org_id}, ${order.plan_id}, ${tx.json(order.plan_snapshot as never)}, ${order.minutes},
              ${order.rate_paise}, ${order.subtotal_paise}, ${order.gst_rate_bp}, ${order.gst_paise},
              ${order.total_paise}, 'gateway', ${payment.id}, now(), 'Paid online', ${order.created_by})
      returning id`;
    // A savepoint so a confirmation problem (e.g. missing GST state) leaves the order in review
    // with the money recorded, instead of losing the payment.
    try {
      await tx.savepoint(
        (sp) => sp`select callingagex.confirm_purchase(${purchase!.id}, ${GATEWAY_ACTOR})`,
      );
    } catch (err) {
      const reason =
        `Could not confirm: ${err instanceof Error ? err.message : 'unknown error'}`.slice(0, 500);
      await tx`update callingagex.payment_orders set status = 'review', gateway_payment_id = ${payment.id},
               purchase_id = ${purchase!.id}, method = ${payment.method ?? null}, last_error = ${reason},
               paid_at = now() where id = ${order.id}`;
      return { outcome: 'review', reason };
    }
    await tx`update callingagex.payment_orders set status = 'paid', gateway_payment_id = ${payment.id},
             purchase_id = ${purchase!.id}, method = ${payment.method ?? null}, paid_at = now(), last_error = null
             where id = ${order.id}`;
    await tx`
      insert into callingagex.audit_logs (actor_type, actor_user_id, org_id, action, target_type, target_id, after)
      values ('system', null, ${order.org_id}, 'payment.captured', 'purchase', ${purchase!.id},
              ${tx.json({ gateway_payment_id: payment.id, amount_paise: payment.amount, minutes: order.minutes })})`;
    await notify(tx, {
      orgId: order.org_id,
      minRole: 'manager',
      type: 'billing.minutes_added',
      title: `${order.minutes.toLocaleString('en-IN')} minutes added`,
      body: 'Your online payment was received. The GST receipt is in Billing → Receipts.',
      link: '/app/billing',
      severity: 'success',
    });
    const [p] = await tx<{ receipt_number: string | null }[]>`
      select receipt_number from callingagex.purchases where id = ${purchase!.id}`;
    return {
      outcome: 'paid',
      purchaseId: purchase!.id,
      receiptNumber: p!.receipt_number,
      alreadyPaid: false,
    };
  });
  return result;
}
