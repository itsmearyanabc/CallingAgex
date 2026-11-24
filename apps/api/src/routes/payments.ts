import { settleGatewayPayment, withService, type SettleResult } from '@agex/db';
import { RazorpayError, verifyPaymentSignature, verifyWebhookSignature } from '@agex/providers';
import { AppError, gstPaise } from '@agex/shared';
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../auth/hooks';
import { writeAudit } from '../lib/audit';
import { parseId } from '../lib/request';
import type { Services } from '../services';
import { inOrg } from './orgs';
import type { StaffOf } from './admin-overview';

function gateway(services: Services) {
  if (!services.razorpay) {
    throw new AppError(
      'service_unavailable',
      'Online payment is not available yet. Please pay by bank transfer or UPI.',
    );
  }
  return services.razorpay;
}

function describe(result: SettleResult) {
  switch (result.outcome) {
    case 'paid':
      return {
        status: 'paid' as const,
        purchase_id: result.purchaseId,
        receipt_number: result.receiptNumber,
      };
    case 'review':
      return {
        status: 'review' as const,
        message: 'Payment received. Our team will add your minutes shortly.',
      };
    default:
      return { status: 'processing' as const };
  }
}

/** Asks Razorpay for the truth about an order and settles it if paid (captures if needed). */
export async function recheckOrder(services: Services, gatewayOrderId: string, amount: number) {
  const rp = gateway(services);
  const payments = await rp.client.orderPayments(gatewayOrderId);
  let captured = payments.find((p) => p.status === 'captured');
  const authorized = payments.find((p) => p.status === 'authorized');
  if (!captured && authorized && authorized.amount === amount) {
    captured = await rp.client.capturePayment(authorized.id, amount);
  }
  if (!captured) {
    const failed = payments.find((p) => p.status === 'failed');
    if (failed) {
      await withService(
        services.sql,
        (
          tx,
        ) => tx`update callingagex.payment_orders set last_error = ${(failed.error_description ?? 'Payment failed').slice(0, 500)}
                   where gateway_order_id = ${gatewayOrderId} and status = 'created'`,
      );
    }
    return { outcome: 'not_captured' } as SettleResult;
  }
  return settleGatewayPayment(services.sql, gatewayOrderId, captured);
}

export const paymentRoutes: FastifyPluginAsync<{ services: Services }> = async (
  app,
  { services },
) => {
  const { sql } = services;
  app.addHook('preHandler', authenticate(services.verifyToken));

  /** Whether "Pay online" is shown, and the public Checkout key. */
  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/payments/config', async (request) => {
    await inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'billing.view' },
      async () => null,
    );
    return { enabled: Boolean(services.razorpay), key_id: services.razorpay?.client.keyId ?? null };
  });

  /** Starts a checkout for a plan. The price comes from our database, never from the browser. */
  app.post<{ Params: { orgId: string } }>(
    '/orgs/:orgId/payments/orders',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const rp = gateway(services);
      const { plan_id } = z
        .object({ plan_id: z.string().uuid() })
        .strict()
        .parse(request.body ?? {});
      const ctx = await inOrg(
        services,
        request,
        request.params.orgId,
        { permission: 'billing.request', write: true },
        async (_tx, c) => c,
      );
      const order = await withService(sql, async (tx) => {
        const [plan] = await tx<
          {
            id: string;
            name: string;
            minutes: number;
            rate_paise: number;
            gst_rate_bp: number;
            features: unknown;
          }[]
        >`
          select id, name, minutes, rate_paise, gst_rate_bp, features from callingagex.plans
          where id = ${plan_id} and is_active
            and (visibility = 'public' or (visibility = 'reseller' and exists (
              select 1 from callingagex.organizations where id = ${ctx.orgId} and type = 'reseller')))`;
        if (!plan) throw new AppError('not_found', 'Plan not found');
        const [orgType] = await tx<
          { type: string }[]
        >`select type from callingagex.organizations where id = ${ctx.orgId}`;
        if (orgType?.type === 'reseller_client') {
          throw new AppError(
            'forbidden',
            'Your minutes are provided by your service provider. Please contact them.',
          );
        }
        const [check] = await tx<
          {
            state_code: string | null;
            company_state: string | null;
            email: string | null;
            name: string;
          }[]
        >`
          select o.state_code, s.company_state_code as company_state, o.name,
                 (select email from callingagex.profiles where id = ${ctx.auth.userId}) as email
          from callingagex.organizations o cross join callingagex.platform_settings s
          where o.id = ${ctx.orgId} and s.id = 1`;
        if (!check!.state_code) {
          throw new AppError(
            'conflict',
            'Add your state in Settings first: it decides the GST on your receipt.',
          );
        }
        if (!check!.company_state) {
          throw new AppError(
            'service_unavailable',
            'Online payment is not available yet. Please contact support.',
          );
        }
        const subtotal = plan.minutes * plan.rate_paise;
        const gst = gstPaise(subtotal, plan.gst_rate_bp);
        const [row] = await tx<{ id: string }[]>`
          insert into callingagex.payment_orders (org_id, plan_id, plan_snapshot, minutes, rate_paise, subtotal_paise,
            gst_rate_bp, gst_paise, total_paise, created_by)
          values (${ctx.orgId}, ${plan.id}, ${tx.json({ name: plan.name, minutes: plan.minutes, rate_paise: plan.rate_paise, features: plan.features as never })},
                  ${plan.minutes}, ${plan.rate_paise}, ${subtotal}, ${plan.gst_rate_bp}, ${gst}, ${subtotal + gst}, ${ctx.auth.userId})
          returning id`;
        return { id: row!.id, total: subtotal + gst, plan, org: check! };
      });
      let gatewayOrder;
      try {
        gatewayOrder = await rp.client.createOrder({
          amount: order.total,
          receipt: order.id.replace(/-/g, '').slice(0, 32),
          notes: { payment_order_id: order.id, org_id: ctx.orgId },
        });
      } catch (err) {
        request.log.error({ err }, 'razorpay order creation failed');
        await withService(
          sql,
          (tx) => tx`update callingagex.payment_orders set status = 'failed',
          last_error = 'Could not start checkout' where id = ${order.id}`,
        );
        throw new AppError(
          'service_unavailable',
          'Could not start the payment. Please try again in a minute.',
        );
      }
      await withService(
        sql,
        (tx) =>
          tx`update callingagex.payment_orders set gateway_order_id = ${gatewayOrder.id} where id = ${order.id}`,
      );
      return reply.status(201).send({
        payment_order_id: order.id,
        checkout: {
          key: rp.client.keyId,
          order_id: gatewayOrder.id,
          amount: order.total,
          currency: 'INR',
          name: 'Calling Agex',
          description: `${order.plan.name}: ${order.plan.minutes.toLocaleString('en-IN')} minutes`,
          prefill: { email: order.org.email ?? undefined, name: order.org.name },
          notes: { payment_order_id: order.id },
        },
      });
    },
  );

  /**
   * Checkout success callback. The signature proves the browser didn't invent the ids; we still
   * ask Razorpay for the payment itself before adding minutes.
   */
  app.post<{ Params: { orgId: string } }>('/orgs/:orgId/payments/verify', async (request) => {
    const rp = gateway(services);
    const body = z
      .object({
        razorpay_order_id: z.string().min(5).max(60),
        razorpay_payment_id: z.string().min(5).max(60),
        razorpay_signature: z.string().regex(/^[0-9a-f]{64}$/),
      })
      .strict()
      .parse(request.body ?? {});
    const ctx = await inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'billing.view' },
      async (_tx, c) => c,
    );
    const [order] = await withService(
      sql,
      (tx) => tx<{ total_paise: string }[]>`
        select total_paise from callingagex.payment_orders where gateway_order_id = ${body.razorpay_order_id} and org_id = ${ctx.orgId}`,
    );
    if (!order) throw new AppError('not_found', 'Payment not found');
    if (
      !verifyPaymentSignature(
        body.razorpay_order_id,
        body.razorpay_payment_id,
        body.razorpay_signature,
        rp.keySecret,
      )
    ) {
      throw new AppError('validation_failed', 'Payment signature did not match.');
    }
    let payment = await rp.client.fetchPayment(body.razorpay_payment_id);
    if (payment.order_id !== body.razorpay_order_id)
      throw new AppError('validation_failed', 'Payment does not belong to this order.');
    if (payment.status === 'authorized' && payment.amount === Number(order.total_paise)) {
      payment = await rp.client.capturePayment(payment.id, payment.amount);
    }
    return describe(await settleGatewayPayment(sql, body.razorpay_order_id, payment));
  });

  app.get<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/payments/orders/:id',
    async (request) => {
      const id = parseId(request.params.id, 'Payment');
      return inOrg(
        services,
        request,
        request.params.orgId,
        { permission: 'billing.view' },
        async (_tx, ctx) => {
          const [row] = await withService(
            sql,
            (tx) => tx`
          select o.id, o.status, o.minutes, o.total_paise, o.created_at, o.paid_at, o.last_error, p.receipt_number
          from callingagex.payment_orders o left join callingagex.purchases p on p.id = o.purchase_id
          where o.id = ${id} and o.org_id = ${ctx.orgId}`,
          );
          if (!row) throw new AppError('not_found', 'Payment not found');
          return { order: row };
        },
      );
    },
  );
};

/** Razorpay webhooks: signature over the raw body, stored first, processed idempotently. */
export const paymentWebhookRoutes: FastifyPluginAsync<{ services: Services }> = async (
  app,
  { services },
) => {
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) =>
    done(null, body),
  );

  app.post(
    '/razorpay',
    { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const rp = services.razorpay;
      if (!rp)
        return reply.status(404).send({
          error: { code: 'not_found', message: 'Not configured', request_id: request.id },
        });
      const raw = typeof request.body === 'string' ? request.body : '';
      const signature = String(request.headers['x-razorpay-signature'] ?? '');
      if (!raw || !signature || !verifyWebhookSignature(raw, signature, rp.webhookSecret)) {
        request.log.warn('razorpay webhook with a bad signature');
        return reply.status(400).send({
          error: { code: 'validation_failed', message: 'Bad signature', request_id: request.id },
        });
      }
      const event = JSON.parse(raw) as {
        event: string;
        payload?: {
          payment?: {
            entity?: {
              id: string;
              order_id: string | null;
              amount: number;
              currency: string;
              status: string;
              method?: string;
              error_description?: string;
            };
          };
        };
      };
      const eventId =
        String(request.headers['x-razorpay-event-id'] ?? '') ||
        `${event.event}:${event.payload?.payment?.entity?.id ?? raw.length}`;
      const [stored] = await withService(
        services.sql,
        (tx) => tx<{ id: string }[]>`
        insert into callingagex.gateway_events (gateway, event_id, event_type, payload)
        values ('razorpay', ${eventId}, ${event.event}, ${tx.json(event as never)})
        on conflict (gateway, event_id) do nothing returning id`,
      );
      if (!stored) return { ok: true, duplicate: true };

      let error: string | null = null;
      try {
        const payment = event.payload?.payment?.entity;
        if (
          payment?.order_id &&
          (event.event === 'payment.captured' || event.event === 'order.paid')
        ) {
          await settleGatewayPayment(services.sql, payment.order_id, payment);
        } else if (payment?.order_id && event.event === 'payment.failed') {
          await withService(
            services.sql,
            (
              tx,
            ) => tx`update callingagex.payment_orders set last_error = ${(payment.error_description ?? 'Payment failed').slice(0, 500)}
                     where gateway_order_id = ${payment.order_id} and status = 'created'`,
          );
        } else if (payment?.order_id && event.event === 'payment.authorized') {
          const [order] = await withService(
            services.sql,
            (tx) =>
              tx<
                { total_paise: string }[]
              >`select total_paise from callingagex.payment_orders where gateway_order_id = ${payment.order_id}`,
          );
          if (order && payment.amount === Number(order.total_paise)) {
            const capturedPayment = await rp.client.capturePayment(payment.id, payment.amount);
            await settleGatewayPayment(services.sql, payment.order_id, capturedPayment);
          }
        }
      } catch (err) {
        error = err instanceof Error ? err.message.slice(0, 500) : 'processing failed';
        request.log.error({ err, eventId }, 'razorpay webhook processing failed');
      }
      await withService(
        services.sql,
        (tx) =>
          tx`update callingagex.gateway_events set processed_at = now(), error = ${error} where id = ${stored.id}`,
      );
      // 5xx makes Razorpay retry; the event is stored, and the nightly recheck also covers it.
      return error ? reply.status(500).send({ ok: false }) : { ok: true };
    },
  );
};

export function registerAdminPayments(app: FastifyInstance, services: Services, staffOf: StaffOf) {
  const { sql } = services;

  app.get<{ Querystring: { status?: string } }>('/admin/payments', async (request) => {
    staffOf(request);
    const status = z
      .enum(['created', 'paid', 'failed', 'expired', 'refunded', 'review'])
      .optional()
      .parse(request.query.status || undefined);
    const payments = await withService(
      sql,
      (tx) => tx`
        select o.id, o.org_id, g.name as org_name, o.status, o.minutes, o.total_paise, o.gateway_order_id,
               o.gateway_payment_id, o.method, o.last_error, o.created_at, o.paid_at, o.refunded_at,
               p.receipt_number, p.id as purchase_id, p.status as purchase_status,
               (o.plan_snapshot ->> 'name') as plan_name
        from callingagex.payment_orders o
        join callingagex.organizations g on g.id = o.org_id
        left join callingagex.purchases p on p.id = o.purchase_id
        ${status ? tx`where o.status = ${status}` : tx`where o.status <> 'created' or o.created_at > now() - interval '3 days'`}
        order by o.created_at desc limit 300`,
    );
    return { payments, enabled: Boolean(services.razorpay) };
  });

  /** Ask Razorpay again (e.g. a customer says they paid but nothing happened). */
  app.post<{ Params: { id: string } }>('/admin/payments/:id/recheck', async (request) => {
    staffOf(request, 'purchases.record');
    const id = parseId(request.params.id, 'Payment');
    const [order] = await withService(
      sql,
      (tx) => tx<{ gateway_order_id: string | null; total_paise: string }[]>`
        select gateway_order_id, total_paise from callingagex.payment_orders where id = ${id}`,
    );
    if (!order?.gateway_order_id) throw new AppError('not_found', 'Payment not found');
    return describe(
      await recheckOrder(services, order.gateway_order_id, Number(order.total_paise)),
    );
  });

  /**
   * Full refund of an online payment whose minutes are all unused: voids the purchase (removing
   * its minutes) and refunds the money through Razorpay. Partly used purchases: adjust instead.
   */
  app.post<{ Params: { id: string } }>('/admin/payments/:id/refund', async (request) => {
    const staff = staffOf(request, 'purchases.confirm');
    const rp = gateway(services);
    const id = parseId(request.params.id, 'Payment');
    const { reason } = z
      .object({ reason: z.string().trim().min(5).max(500) })
      .strict()
      .parse(request.body ?? {});
    const [order] = await withService(
      sql,
      (tx) => tx<
        {
          status: string;
          purchase_id: string | null;
          gateway_payment_id: string | null;
          total_paise: string;
          org_id: string;
        }[]
      >`
        select status, purchase_id, gateway_payment_id, total_paise, org_id from callingagex.payment_orders where id = ${id}`,
    );
    if (!order) throw new AppError('not_found', 'Payment not found');
    if (order.status !== 'paid' || !order.purchase_id || !order.gateway_payment_id) {
      throw new AppError('conflict', 'Only paid online payments can be refunded here.');
    }
    // Remove the minutes first (fails if any were used), then refund the money.
    await withService(
      sql,
      (tx) =>
        tx`select callingagex.void_purchase(${order.purchase_id}, ${staff.auth.userId}, ${`Refund: ${reason}`})`,
    );
    let refundId: string;
    try {
      const refund = await rp.client.refundPayment(order.gateway_payment_id, {
        amount: Number(order.total_paise),
        notes: { reason: reason.slice(0, 200) },
      });
      refundId = refund.id;
    } catch (err) {
      request.log.error({ err }, 'razorpay refund failed after voiding the purchase');
      await withService(
        sql,
        (tx) => tx`update callingagex.payment_orders set status = 'review',
        last_error = ${`Minutes removed but the refund failed: ${err instanceof RazorpayError ? err.message : 'gateway error'}. Refund in the Razorpay dashboard.`.slice(0, 500)}
        where id = ${id}`,
      );
      throw new AppError(
        'service_unavailable',
        'Minutes were removed but Razorpay refused the refund. Refund it in the Razorpay dashboard.',
      );
    }
    await withService(sql, async (tx) => {
      await tx`update callingagex.payment_orders set status = 'refunded', refund_id = ${refundId},
               refunded_at = now(), refunded_by = ${staff.auth.userId} where id = ${id}`;
      await writeAudit(tx, request as FastifyRequest, {
        actorType: 'staff',
        actorUserId: staff.auth.userId,
        orgId: order.org_id,
        action: 'payment.refunded',
        targetType: 'payment_order',
        targetId: id,
        reason,
        after: { refund_id: refundId, amount_paise: Number(order.total_paise) },
      });
    });
    return { refunded: true, refund_id: refundId };
  });
}
