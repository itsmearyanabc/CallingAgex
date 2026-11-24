import { notify, withService } from '@agex/db';
import { AppError, quote, type StaffPermission, type StaffRole } from '@agex/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AuthClaims } from '../auth/verify';
import { writeAudit } from '../lib/audit';
import type { ReceiptData } from '../lib/receipt';
import { decodeCursor, diff, encodeCursor, parseId, setClause } from '../lib/request';
import type { Services } from '../services';
import { PLAN_COLUMNS, sendReceipt, withPrice } from './billing';

type StaffOf = (
  request: FastifyRequest,
  permission?: StaffPermission,
) => { auth: AuthClaims; role: StaffRole };

const featuresSchema = z
  .object({
    max_agents: z.number().int().min(0).max(1000).optional(),
    max_concurrent_campaigns: z.number().int().min(0).max(1000).optional(),
    api_access: z.boolean().optional(),
    priority_support: z.boolean().optional(),
  })
  .strict();

const planSchema = z
  .object({
    code: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9-]{2,40}$/, 'Lowercase letters, digits and dashes'),
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().max(500).nullable().optional(),
    minutes: z.number().int().min(1).max(10_000_000),
    rate_paise: z.number().int().min(1).max(100_000),
    gst_rate_bp: z.number().int().min(0).max(10_000).optional(),
    features: featuresSchema.optional(),
    visibility: z.enum(['public', 'hidden', 'reseller']).optional(),
    is_active: z.boolean().optional(),
    sort_order: z.number().int().min(0).max(10_000).optional(),
    badge: z.string().trim().max(30).nullable().optional(),
  })
  .strict();

const reasonSchema = z.object({ reason: z.string().trim().min(5).max(500) }).strict();

/** Current month in India time, or an explicit [from, to) range. */
function period(query: { from?: string; to?: string }) {
  const date = z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional();
  const from = date.parse(query.from);
  const to = date.parse(query.to);
  return { from: from ?? null, to: to ?? null };
}

export function registerAdminBilling(app: FastifyInstance, services: Services, staffOf: StaffOf) {
  const { sql } = services;

  // ------------------------------------------------------------------------------ plans
  app.get('/admin/plans', async (request) => {
    staffOf(request);
    const plans = await withService(sql, (tx) =>
      tx.unsafe<{ subtotal_paise: string; gst_rate_bp: number }[]>(
        `select ${PLAN_COLUMNS},
                (select count(*)::int from callingagex.purchases p where p.plan_id = plans.id and p.status = 'confirmed') as times_sold
         from callingagex.plans order by is_active desc, sort_order, minutes`,
      ),
    );
    return { plans: plans.map(withPrice) };
  });

  app.post('/admin/plans', async (request, reply) => {
    const staff = staffOf(request, 'plans.manage');
    const body = planSchema.parse(request.body ?? {});
    const plan = await withService(sql, async (tx) => {
      const [defaults] = await tx<{ gst_rate_bp: number }[]>`
        select gst_rate_bp from callingagex.platform_settings where id = 1`;
      const values = {
        ...body,
        gst_rate_bp: body.gst_rate_bp ?? defaults?.gst_rate_bp ?? 1800,
        features: tx.json((body.features ?? {}) as never),
        created_by: staff.auth.userId,
      };
      const [created] = await tx<{ id: string; subtotal_paise: string; gst_rate_bp: number }[]>`
        insert into callingagex.plans ${tx(values as never, ...(Object.keys(values) as never[]))}
        returning id, subtotal_paise, gst_rate_bp`;
      await writeAudit(tx, request, {
        actorType: 'staff',
        actorUserId: staff.auth.userId,
        action: 'admin.plan_created',
        targetType: 'plan',
        targetId: created!.id,
        after: body,
      });
      const [full] = await tx.unsafe<{ subtotal_paise: string; gst_rate_bp: number }[]>(
        `select ${PLAN_COLUMNS} from callingagex.plans where id = $1`,
        [created!.id],
      );
      return withPrice(full!);
    });
    return reply.status(201).send({ plan });
  });

  app.patch<{ Params: { id: string } }>('/admin/plans/:id', async (request) => {
    const staff = staffOf(request, 'plans.manage');
    const id = parseId(request.params.id, 'Plan');
    const body = planSchema.partial().parse(request.body ?? {});
    return withService(sql, async (tx) => {
      const [before] = await tx.unsafe<Record<string, unknown>[]>(
        `select ${PLAN_COLUMNS} from callingagex.plans where id = $1 for update`,
        [id],
      );
      if (!before) throw new AppError('not_found', 'Plan not found');
      const payload: Record<string, unknown> = { ...body };
      if (body.features) payload.features = tx.json(body.features as never);
      if (Object.keys(payload).length) {
        await tx`update callingagex.plans set ${setClause(tx, payload)} where id = ${id}`;
      }
      const [after] = await tx.unsafe<{ subtotal_paise: string; gst_rate_bp: number }[]>(
        `select ${PLAN_COLUMNS} from callingagex.plans where id = $1`,
        [id],
      );
      const changes = diff(before, after as Record<string, unknown>);
      if (changes) {
        await writeAudit(tx, request, {
          actorType: 'staff',
          actorUserId: staff.auth.userId,
          action: 'admin.plan_updated',
          targetType: 'plan',
          targetId: id,
          ...changes,
        });
      }
      return { plan: withPrice(after!) };
    });
  });

  // ------------------------------------------------------------------------------ purchase requests
  app.get<{ Querystring: { status?: string } }>('/admin/purchase-requests', async (request) => {
    staffOf(request);
    const status = z
      .enum(['open', 'fulfilled', 'cancelled'])
      .default('open')
      .parse(request.query.status || undefined);
    const requests = await withService(
      sql,
      (tx) => tx`
      select r.id, r.org_id, o.name as org_name, r.plan_id, p.name as plan_name, r.quote, r.note,
             r.status, r.created_at, r.handled_at, r.cancel_reason, pr.email as requested_by_email
      from callingagex.purchase_requests r
      join callingagex.organizations o on o.id = r.org_id
      join callingagex.plans p on p.id = r.plan_id
      left join callingagex.profiles pr on pr.id = r.requested_by
      where r.status = ${status}
      order by r.created_at ${status === 'open' ? tx`asc` : tx`desc`}
      limit 200`,
    );
    return { requests };
  });

  app.post<{ Params: { id: string } }>('/admin/purchase-requests/:id/cancel', async (request) => {
    const staff = staffOf(request, 'purchases.record');
    const id = parseId(request.params.id, 'Purchase request');
    const { reason } = reasonSchema.parse(request.body ?? {});
    return withService(sql, async (tx) => {
      const [row] = await tx<{ org_id: string }[]>`
        update callingagex.purchase_requests
           set status = 'cancelled', cancel_reason = ${reason},
               handled_by = ${staff.auth.userId}, handled_at = now()
         where id = ${id} and status = 'open'
        returning org_id`;
      if (!row) throw new AppError('not_found', 'Open request not found');
      await writeAudit(tx, request, {
        actorType: 'staff',
        actorUserId: staff.auth.userId,
        orgId: row.org_id,
        action: 'admin.purchase_request_cancelled',
        targetType: 'purchase_request',
        targetId: id,
        reason,
      });
      return { cancelled: true };
    });
  });

  // ------------------------------------------------------------------------------ purchases
  app.get<{ Querystring: { status?: string; org_id?: string; cursor?: string; limit?: string } }>(
    '/admin/purchases',
    async (request) => {
      staffOf(request);
      const status = z
        .enum(['pending', 'confirmed', 'void'])
        .optional()
        .parse(request.query.status || undefined);
      const orgId = request.query.org_id ? parseId(request.query.org_id, 'Organization') : null;
      const limit = z.coerce.number().int().min(1).max(200).default(50).parse(request.query.limit);
      const after = decodeCursor(
        request.query.cursor,
        z.object({ c: z.string(), i: z.string().uuid() }),
      );
      const rows = await withService(
        sql,
        (tx) => tx<{ id: string; created_at: Date }[]>`
        select p.id, p.org_id, o.name as org_name, p.status, p.minutes, p.rate_paise,
               p.subtotal_paise, p.gst_paise, p.total_paise, p.gst_type, p.payment_method,
               p.payment_reference, p.paid_at, p.receipt_number, p.note, p.created_at,
               p.confirmed_at, p.voided_at, p.void_reason, p.plan_snapshot->>'name' as plan_name,
               rb.email as recorded_by_email, cb.email as confirmed_by_email
        from callingagex.purchases p
        join callingagex.organizations o on o.id = p.org_id
        left join callingagex.profiles rb on rb.id = p.recorded_by
        left join callingagex.profiles cb on cb.id = p.confirmed_by
        where true
          ${status ? tx`and p.status = ${status}` : tx``}
          ${orgId ? tx`and p.org_id = ${orgId}` : tx``}
          ${after ? tx`and (p.created_at, p.id) < (${after.c}::timestamptz, ${after.i}::uuid)` : tx``}
        order by p.created_at desc, p.id desc
        limit ${limit + 1}`,
      );
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      return {
        items: page,
        next_cursor:
          rows.length > limit && last
            ? encodeCursor({ c: last.created_at.toISOString(), i: last.id })
            : null,
      };
    },
  );

  /** Records a payment received offline (UPI / bank transfer). Minutes arrive on confirmation. */
  app.post('/admin/purchases', async (request, reply) => {
    const staff = staffOf(request, 'purchases.record');
    const body = z
      .object({
        org_id: z.string().uuid(),
        purchase_request_id: z.string().uuid().optional(),
        plan_id: z.string().uuid().optional(),
        minutes: z.number().int().min(1).max(10_000_000).optional(),
        rate_paise: z.number().int().min(1).max(100_000).optional(),
        payment_method: z.enum(['bank_transfer', 'upi', 'cheque', 'cash', 'other']),
        payment_reference: z.string().trim().min(3).max(100).optional(),
        paid_at: z.string().datetime({ offset: true }).optional(),
        note: z.string().trim().max(500).optional(),
      })
      .strict()
      .parse(request.body ?? {});

    const purchase = await withService(sql, async (tx) => {
      const [org] = await tx`select id from callingagex.organizations where id = ${body.org_id}`;
      if (!org) throw new AppError('not_found', 'Organization not found');

      let planId = body.plan_id ?? null;
      if (body.purchase_request_id) {
        const [req] = await tx<{ plan_id: string; org_id: string; status: string }[]>`
          select plan_id, org_id, status from callingagex.purchase_requests
          where id = ${body.purchase_request_id} for update`;
        if (!req || req.org_id !== body.org_id)
          throw new AppError('not_found', 'Purchase request not found');
        if (req.status !== 'open')
          throw new AppError('conflict', 'This request is no longer open.');
        planId = planId ?? req.plan_id;
      }

      const [settings] = await tx<{ gst_rate_bp: number }[]>`
        select gst_rate_bp from callingagex.platform_settings where id = 1`;
      let plan:
        | {
            id: string;
            name: string;
            code: string;
            minutes: number;
            rate_paise: number;
            gst_rate_bp: number;
            features: unknown;
          }
        | undefined;
      if (planId) {
        [plan] = await tx`
          select id, name, code, minutes, rate_paise, gst_rate_bp, features
          from callingagex.plans where id = ${planId}`;
        if (!plan) throw new AppError('not_found', 'Plan not found');
      }
      const minutes = body.minutes ?? plan?.minutes;
      const rate = body.rate_paise ?? plan?.rate_paise;
      if (!minutes || !rate) {
        throw new AppError(
          'validation_failed',
          'Choose a plan, or enter minutes and price per minute.',
        );
      }
      const q = quote(minutes, rate, plan?.gst_rate_bp ?? settings?.gst_rate_bp ?? 1800);
      const custom = Boolean(body.minutes || body.rate_paise);

      const [created] = await tx<{ id: string }[]>`
        insert into callingagex.purchases (
          org_id, purchase_request_id, plan_id, plan_snapshot, minutes, rate_paise, subtotal_paise,
          gst_rate_bp, gst_paise, total_paise, payment_method, payment_reference, paid_at, note,
          recorded_by)
        values (
          ${body.org_id}, ${body.purchase_request_id ?? null}, ${plan?.id ?? null},
          ${plan ? tx.json({ name: plan.name, code: plan.code, features: plan.features, custom } as never) : tx.json({ name: 'Custom minutes', custom: true })},
          ${q.minutes}, ${q.rate_paise}, ${q.subtotal_paise}, ${q.gst_rate_bp}, ${q.gst_paise},
          ${q.total_paise}, ${body.payment_method}, ${body.payment_reference ?? null},
          ${body.paid_at ?? null}, ${body.note ?? null}, ${staff.auth.userId})
        returning id`;
      await writeAudit(tx, request, {
        actorType: 'staff',
        actorUserId: staff.auth.userId,
        orgId: body.org_id,
        action: 'admin.purchase_recorded',
        targetType: 'purchase',
        targetId: created!.id,
        after: {
          ...q,
          payment_method: body.payment_method,
          payment_reference: body.payment_reference,
          custom,
        },
      });
      const [row] = await tx`select * from callingagex.purchases where id = ${created!.id}`;
      return row;
    });
    return reply.status(201).send({ purchase });
  });

  app.post<{ Params: { id: string } }>('/admin/purchases/:id/confirm', async (request) => {
    const staff = staffOf(request, 'purchases.confirm');
    const id = parseId(request.params.id, 'Purchase');
    return withService(sql, async (tx) => {
      const [before] = await tx<{ status: string; org_id: string }[]>`
        select status, org_id from callingagex.purchases where id = ${id}`;
      if (!before) throw new AppError('not_found', 'Purchase not found');
      const [purchase] = await tx<
        { receipt_number: string; minutes: number; total_paise: string }[]
      >`
        select * from callingagex.confirm_purchase(${id}, ${staff.auth.userId})`;
      if (before.status === 'pending') {
        await notify(tx, {
          orgId: before.org_id,
          minRole: 'manager',
          type: 'billing.minutes_added',
          title: `${purchase!.minutes.toLocaleString('en-IN')} minutes added to your wallet`,
          body: `Receipt ${purchase!.receipt_number}`,
          link: '/app/billing',
          severity: 'success',
        });
        await writeAudit(tx, request, {
          actorType: 'staff',
          actorUserId: staff.auth.userId,
          orgId: before.org_id,
          action: 'admin.purchase_confirmed',
          targetType: 'purchase',
          targetId: id,
          after: {
            receipt_number: purchase!.receipt_number,
            minutes: purchase!.minutes,
            total_paise: Number(purchase!.total_paise),
          },
        });
      }
      return { purchase, already_confirmed: before.status === 'confirmed' };
    });
  });

  app.post<{ Params: { id: string } }>('/admin/purchases/:id/void', async (request) => {
    const staff = staffOf(request, 'purchases.confirm');
    const id = parseId(request.params.id, 'Purchase');
    const { reason } = reasonSchema.parse(request.body ?? {});
    return withService(sql, async (tx) => {
      const [before] = await tx<{ status: string; org_id: string }[]>`
        select status, org_id from callingagex.purchases where id = ${id}`;
      if (!before) throw new AppError('not_found', 'Purchase not found');
      const [purchase] = await tx`
        select * from callingagex.void_purchase(${id}, ${staff.auth.userId}, ${reason})`;
      if (before.status !== 'void') {
        await writeAudit(tx, request, {
          actorType: 'staff',
          actorUserId: staff.auth.userId,
          orgId: before.org_id,
          action: 'admin.purchase_voided',
          targetType: 'purchase',
          targetId: id,
          reason,
          before: { status: before.status },
          after: { status: 'void' },
        });
      }
      return { purchase };
    });
  });

  app.get<{ Params: { id: string } }>('/admin/purchases/:id/receipt', async (request, reply) => {
    staffOf(request);
    const id = parseId(request.params.id, 'Purchase');
    const [purchase] = await withService(
      sql,
      (tx) => tx<ReceiptData[]>`
      select * from callingagex.purchases where id = ${id} and status = 'confirmed'`,
    );
    if (!purchase) throw new AppError('not_found', 'Receipt not found');
    return sendReceipt(reply, purchase);
  });

  // ------------------------------------------------------------------------------ wallets
  app.get<{ Params: { id: string } }>('/admin/orgs/:id/billing', async (request) => {
    staffOf(request);
    const id = parseId(request.params.id, 'Organization');
    return withService(sql, async (tx) => {
      const [wallet] = await tx`select * from callingagex.wallets where org_id = ${id}`;
      if (!wallet) throw new AppError('not_found', 'Organization not found');
      const lots = await tx`
        select id, source, minutes_total, minutes_remaining, rate_paise, purchase_id, created_at
        from callingagex.minute_lots where org_id = ${id} order by created_at desc limit 50`;
      const ledger = await tx`
        select l.id, l.created_at, l.entry_type, l.available_delta, l.held_delta, l.minutes,
               l.available_after, l.revenue_paise, l.reason, p.email as actor_email
        from callingagex.ledger_entries l left join callingagex.profiles p on p.id = l.actor_user_id
        where l.org_id = ${id} order by l.id desc limit 50`;
      const purchases = await tx`
        select id, status, minutes, total_paise, receipt_number, payment_method, payment_reference,
               created_at, confirmed_at
        from callingagex.purchases where org_id = ${id} order by created_at desc limit 50`;
      const requests = await tx`
        select r.id, r.quote, r.note, r.created_at, p.name as plan_name
        from callingagex.purchase_requests r join callingagex.plans p on p.id = r.plan_id
        where r.org_id = ${id} and r.status = 'open' order by r.created_at`;
      return { wallet, lots, ledger, purchases, open_requests: requests };
    });
  });

  /** ± minutes with a reason. The Idempotency-Key header makes retries/double-clicks safe. */
  app.post<{ Params: { id: string } }>('/admin/orgs/:id/adjustments', async (request) => {
    const staff = staffOf(request, 'purchases.confirm');
    const id = parseId(request.params.id, 'Organization');
    const key = z
      .string()
      .uuid('Send an Idempotency-Key header (UUID)')
      .parse(request.headers['idempotency-key']);
    const body = z
      .object({
        minutes: z
          .number()
          .int()
          .min(-1_000_000)
          .max(1_000_000)
          .refine((n) => n !== 0, 'Must not be zero'),
        reason: z.string().trim().min(5).max(500),
      })
      .strict()
      .parse(request.body ?? {});
    return withService(sql, async (tx) => {
      const ledgerKey = `adjust:${key}`;
      const [existing] = await tx`
        select 1 from callingagex.ledger_entries
        where idempotency_key = ${ledgerKey} or idempotency_key = ${`${ledgerKey}:0`}`;
      await tx`select callingagex.adjust_minutes(${id}, ${body.minutes}, ${body.reason},
               ${staff.auth.userId}, ${ledgerKey})`;
      if (!existing) {
        await writeAudit(tx, request, {
          actorType: 'staff',
          actorUserId: staff.auth.userId,
          orgId: id,
          action: body.minutes > 0 ? 'admin.minutes_added' : 'admin.minutes_removed',
          targetType: 'wallet',
          targetId: id,
          reason: body.reason,
          after: { minutes: body.minutes },
        });
      }
      const [wallet] = await tx`select * from callingagex.wallets where org_id = ${id}`;
      return { wallet, duplicate: Boolean(existing) };
    });
  });

  // ------------------------------------------------------------------------------ reports
  app.get<{ Querystring: { from?: string; to?: string } }>(
    '/admin/billing/summary',
    async (request) => {
      staffOf(request);
      const { from, to } = period(request.query);
      return withService(sql, async (tx) => {
        const [range] = await tx<{ start: Date; end: Date }[]>`
        select coalesce(${from}::date, date_trunc('month', now() at time zone 'Asia/Kolkata')::date)
                 at time zone 'Asia/Kolkata' as start,
               coalesce(${to}::date, (date_trunc('month', now() at time zone 'Asia/Kolkata') + interval '1 month')::date)
                 at time zone 'Asia/Kolkata' as end`;
        const [sold] = await tx`
        select count(*)::int as purchases,
               coalesce(sum(minutes), 0)::bigint as minutes_sold,
               coalesce(sum(subtotal_paise), 0)::bigint as revenue_sold_paise,
               coalesce(sum(gst_paise), 0)::bigint as gst_paise,
               coalesce(sum(cgst_paise), 0)::bigint as cgst_paise,
               coalesce(sum(sgst_paise), 0)::bigint as sgst_paise,
               coalesce(sum(igst_paise), 0)::bigint as igst_paise,
               coalesce(sum(total_paise), 0)::bigint as gross_receipts_paise
        from callingagex.purchases
        where status = 'confirmed' and confirmed_at >= ${range!.start} and confirmed_at < ${range!.end}`;
        const [usage] = await tx`
        select coalesce(sum(minutes) filter (where entry_type = 'usage'), 0)::bigint as minutes_used,
               coalesce(sum(revenue_paise) filter (where entry_type in ('usage', 'deficit_recovery')), 0)::bigint as revenue_consumed_paise,
               coalesce(sum(cost_paise), 0)::bigint as provider_cost_paise,
               coalesce(sum(minutes) filter (where entry_type in ('grant_credit', 'adjustment_credit')), 0)::bigint as minutes_granted
        from callingagex.ledger_entries
        where created_at >= ${range!.start} and created_at < ${range!.end}`;
        const [liability] = await tx`
        select coalesce(sum(minutes_remaining), 0)::bigint as unused_minutes,
               coalesce(sum(minutes_remaining::bigint * rate_paise), 0)::bigint as unused_value_paise
        from callingagex.minute_lots`;
        const [queues] = await tx`
        select (select count(*)::int from callingagex.purchase_requests where status = 'open') as open_requests,
               (select count(*)::int from callingagex.purchases where status = 'pending') as pending_purchases`;
        const revenue = Number(usage!.revenue_consumed_paise);
        const cost = Number(usage!.provider_cost_paise);
        return {
          period: { start: range!.start, end: range!.end },
          ...Object.fromEntries(Object.entries(sold!).map(([k, v]) => [k, Number(v)])),
          ...Object.fromEntries(Object.entries(usage!).map(([k, v]) => [k, Number(v)])),
          gross_margin_paise: revenue - cost,
          unused_minutes: Number(liability!.unused_minutes),
          unused_value_paise: Number(liability!.unused_value_paise),
          ...queues,
        };
      });
    },
  );

  app.get('/admin/billing/invariants', async (request) => {
    staffOf(request);
    const problems = await withService(
      sql,
      (tx) => tx`select * from callingagex.check_wallet_invariants()`,
    );
    return { ok: problems.length === 0, problems };
  });
}
