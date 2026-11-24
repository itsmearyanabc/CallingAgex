import { withService, type Tx } from '@agex/db';
import { AppError, gstPaise } from '@agex/shared';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../auth/hooks';
import { writeAudit } from '../lib/audit';
import { renderReceipt, type ReceiptData } from '../lib/receipt';
import { decodeCursor, encodeCursor, parseId, requireAuth } from '../lib/request';
import type { Services } from '../services';
import { inOrg } from './orgs';

export const PLAN_COLUMNS = `id, code, name, description, minutes, rate_paise, gst_rate_bp,
  subtotal_paise, features, visibility, is_active, sort_order, badge, created_at, updated_at`;

interface PlanRow {
  subtotal_paise: string | number;
  gst_rate_bp: number;
  [key: string]: unknown;
}

/** Adds GST and total to a plan row (numbers, paise). */
export function withPrice<T extends PlanRow>(plan: T) {
  const subtotal = Number(plan.subtotal_paise);
  const gst = gstPaise(subtotal, plan.gst_rate_bp);
  return { ...plan, subtotal_paise: subtotal, gst_paise: gst, total_paise: subtotal + gst };
}

export async function sendReceipt(reply: FastifyReply, purchase: ReceiptData) {
  const bytes = await renderReceipt(purchase);
  const filename = `${purchase.receipt_number.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`;
  return reply
    .header('content-type', 'application/pdf')
    .header('content-disposition', `attachment; filename="${filename}"`)
    .send(Buffer.from(bytes));
}

export async function paymentDetails(tx: Tx) {
  const [s] = await tx<
    {
      company_legal_name: string | null;
      bank_details: Record<string, string> | null;
      support_email: string | null;
    }[]
  >`select company_legal_name, bank_details, support_email
    from callingagex.platform_settings where id = 1`;
  return {
    payee: s?.company_legal_name ?? 'ARMEDIAS',
    bank_details: s?.bank_details ?? null,
    support_email: s?.support_email ?? null,
  };
}

const LEDGER_LABELS: Record<string, string> = {
  purchase_credit: 'Minutes purchased',
  grant_credit: 'Bonus minutes',
  adjustment_credit: 'Minutes added by support',
  adjustment_debit: 'Minutes removed by support',
  hold: 'Reserved for calls',
  hold_release: 'Unused reservation returned',
  usage: 'Call minutes used',
  deficit_recovery: 'Earlier overrun settled',
  purchase_void: 'Purchase cancelled',
};

/** Public pricing (no sign-in) — used by the pricing page. */
export const publicBillingRoutes: FastifyPluginAsync<{ services: Services }> = async (
  app,
  { services },
) => {
  app.get('/plans/public', async () => {
    const plans = await withService(services.sql, (tx) =>
      tx.unsafe<PlanRow[]>(
        `select ${PLAN_COLUMNS} from callingagex.plans
         where is_active and visibility = 'public' order by sort_order, minutes`,
      ),
    );
    return { plans: plans.map(withPrice) };
  });
};

export const billingRoutes: FastifyPluginAsync<{ services: Services }> = async (
  app,
  { services },
) => {
  const { sql } = services;
  app.addHook('preHandler', authenticate(services.verifyToken));

  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/wallet', async (request) =>
    inOrg(services, request, request.params.orgId, { permission: 'org.view' }, async (tx, ctx) => {
      const [wallet] = await tx`
        select w.available_minutes, w.held_minutes, w.deficit_minutes,
               w.lifetime_credited_minutes, w.lifetime_used_minutes, w.updated_at,
               s.low_balance_minutes
        from callingagex.wallets w
        join callingagex.org_settings s on s.org_id = w.org_id
        where w.org_id = ${ctx.orgId}`;
      return {
        wallet: {
          ...wallet,
          low_balance:
            Number(wallet?.available_minutes ?? 0) <= Number(wallet?.low_balance_minutes ?? 0),
        },
      };
    }),
  );

  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/plans', async (request) =>
    inOrg(services, request, request.params.orgId, { permission: 'org.view' }, async (tx, ctx) => {
      const [org] = await tx<{ type: string }[]>`
        select type from callingagex.organizations where id = ${ctx.orgId}`;
      // Reseller clients get minutes from their reseller, not from us.
      if (org?.type === 'reseller_client') return { plans: [], provided_by_reseller: true };
      const plans = await tx.unsafe<PlanRow[]>(
        `select ${PLAN_COLUMNS} from callingagex.plans
         where visibility = 'public' or ($1 and visibility = 'reseller')
         order by sort_order, minutes`,
        [org?.type === 'reseller'],
      );
      return { plans: plans.map(withPrice), provided_by_reseller: false };
    }),
  );

  app.get<{ Params: { orgId: string }; Querystring: { cursor?: string; limit?: string } }>(
    '/orgs/:orgId/ledger',
    async (request) => {
      const limit = z.coerce.number().int().min(1).max(200).default(50).parse(request.query.limit);
      const after = decodeCursor(request.query.cursor, z.number().int().positive());
      return inOrg(
        services,
        request,
        request.params.orgId,
        { permission: 'billing.view' },
        async (tx, ctx) => {
          const rows = await tx<{ id: string; entry_type: string }[]>`
            select id, created_at, entry_type, available_delta, held_delta, minutes,
                   available_after, held_after, deficit_after, purchase_id, call_id, reason
            from callingagex.ledger_entries
            where org_id = ${ctx.orgId} ${after ? tx`and id < ${after}` : tx``}
            order by id desc limit ${limit + 1}`;
          const page = rows.slice(0, limit);
          return {
            items: page.map((row) => ({
              ...row,
              label: LEDGER_LABELS[row.entry_type] ?? row.entry_type,
            })),
            next_cursor:
              rows.length > limit ? encodeCursor(Number(page[page.length - 1]!.id)) : null,
          };
        },
      );
    },
  );

  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/payment-details', async (request) => {
    await inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'billing.request' },
      async () => null,
    );
    return withService(sql, paymentDetails);
  });

  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/purchase-requests', async (request) =>
    inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'billing.view' },
      async (tx, ctx) => {
        const requests = await tx`
        select r.id, r.status, r.quote, r.note, r.created_at, r.cancel_reason, p.name as plan_name
        from callingagex.purchase_requests r
        join callingagex.plans p on p.id = r.plan_id
        where r.org_id = ${ctx.orgId}
        order by r.created_at desc limit 50`;
        return { requests };
      },
    ),
  );

  /** "I want to buy this plan" — staff then record the payment and confirm it. */
  app.post<{ Params: { orgId: string } }>(
    '/orgs/:orgId/purchase-requests',
    async (request, reply) => {
      const body = z
        .object({
          plan_id: z.string().uuid(),
          note: z.string().trim().max(500).optional(),
        })
        .strict()
        .parse(request.body ?? {});
      const result = await inOrg(
        services,
        request,
        request.params.orgId,
        { permission: 'billing.request', write: true },
        async (tx, ctx) => {
          const [org] = await tx<{ type: string }[]>`
            select type from callingagex.organizations where id = ${ctx.orgId}`;
          if (org?.type === 'reseller_client') {
            throw new AppError(
              'forbidden',
              'Your minutes are provided by your service provider. Please contact them.',
            );
          }
          const [plan] = await tx.unsafe<PlanRow[]>(
            `select ${PLAN_COLUMNS} from callingagex.plans
             where id = $1 and (visibility = 'public' or ($2 and visibility = 'reseller'))`,
            [body.plan_id, org?.type === 'reseller'],
          );
          if (!plan) throw new AppError('not_found', 'Plan not found');
          const priced = withPrice(plan);
          const quote = {
            plan_name: plan.name,
            minutes: plan.minutes,
            rate_paise: plan.rate_paise,
            gst_rate_bp: plan.gst_rate_bp,
            subtotal_paise: priced.subtotal_paise,
            gst_paise: priced.gst_paise,
            total_paise: priced.total_paise,
          };
          // A double-click shouldn't create two requests.
          const [recent] = await tx`
            select id, status, quote, note, created_at from callingagex.purchase_requests
            where org_id = ${ctx.orgId} and plan_id = ${body.plan_id} and status = 'open'
              and created_at > now() - interval '2 minutes'
            order by created_at desc limit 1`;
          if (recent) return { request: recent, duplicate: true };
          const [created] = await tx`
            insert into callingagex.purchase_requests (org_id, plan_id, quote, note, requested_by)
            values (${ctx.orgId}, ${body.plan_id}, ${tx.json(quote as never)}, ${body.note ?? null}, ${ctx.auth.userId})
            returning id, status, quote, note, created_at`;
          await writeAudit(tx, request, {
            actorType: 'customer',
            actorUserId: ctx.auth.userId,
            orgId: ctx.orgId,
            action: 'billing.purchase_requested',
            targetType: 'purchase_request',
            targetId: created!.id,
            after: quote,
          });
          return { request: created, duplicate: false };
        },
      );
      const payment = await withService(sql, paymentDetails);
      return reply.status(result.duplicate ? 200 : 201).send({ request: result.request, payment });
    },
  );

  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/purchase-requests/:id/cancel',
    async (request) => {
      const id = parseId(request.params.id, 'Purchase request');
      return inOrg(
        services,
        request,
        request.params.orgId,
        { permission: 'billing.request', write: true },
        async (tx, ctx) => {
          const [row] = await tx`
            update callingagex.purchase_requests
               set status = 'cancelled', handled_by = ${ctx.auth.userId}, handled_at = now(),
                   cancel_reason = 'Cancelled by customer'
             where id = ${id} and org_id = ${ctx.orgId} and status = 'open'
            returning id, status`;
          if (!row) throw new AppError('not_found', 'Open request not found');
          await writeAudit(tx, request, {
            actorType: 'customer',
            actorUserId: ctx.auth.userId,
            orgId: ctx.orgId,
            action: 'billing.purchase_request_cancelled',
            targetType: 'purchase_request',
            targetId: id,
          });
          return { request: row };
        },
      );
    },
  );

  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/purchases', async (request) =>
    inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'billing.view' },
      async (tx, ctx) => {
        const purchases = await tx`
        select id, status, minutes, rate_paise, subtotal_paise, gst_paise, total_paise, gst_type,
               cgst_paise, sgst_paise, igst_paise, payment_method, payment_reference, paid_at,
               receipt_number, confirmed_at, created_at, plan_snapshot->>'name' as plan_name
        from callingagex.purchases
        where org_id = ${ctx.orgId} and status = 'confirmed'
        order by confirmed_at desc limit 100`;
        return { purchases };
      },
    ),
  );

  app.get<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/purchases/:id/receipt',
    async (request, reply) => {
      const id = parseId(request.params.id, 'Purchase');
      const purchase = await inOrg(
        services,
        request,
        request.params.orgId,
        { permission: 'billing.view' },
        async (tx, ctx) => {
          const [row] = await tx<ReceiptData[]>`
            select * from callingagex.purchases
            where id = ${id} and org_id = ${ctx.orgId} and status = 'confirmed'`;
          return row;
        },
      );
      if (!purchase) throw new AppError('not_found', 'Receipt not found');
      requireAuth(request);
      return sendReceipt(reply, purchase);
    },
  );
};
