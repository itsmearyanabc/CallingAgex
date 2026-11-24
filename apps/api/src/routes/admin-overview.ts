import {
  addDaysIso,
  evaluateAlerts,
  istStart,
  periodDates,
  platformKpis,
  poolStatus,
  withService,
  type Period,
} from '@agex/db';
import { AppError, toCsv, type StaffPermission, type StaffRole } from '@agex/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AuthClaims } from '../auth/verify';
import { writeAudit } from '../lib/audit';
import { parseId } from '../lib/request';
import type { Services } from '../services';

export type StaffOf = (
  request: FastifyRequest,
  permission?: StaffPermission,
) => { auth: AuthClaims; role: StaffRole };

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const PERIODS = ['today', 'yesterday', '7d', '30d', 'mtd', 'last_month'] as const;

/** [from, to] India dates from ?period or ?from&to; at most 366 days. */
function range(query: { period?: string; from?: string; to?: string }): {
  from: string;
  to: string;
} {
  if (query.from || query.to) {
    const from = isoDay.parse(query.from);
    const to = isoDay.parse(query.to);
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
    if (days < 1 || days > 366)
      throw new AppError('validation_failed', 'Choose a range of 1 to 366 days.');
    return { from, to };
  }
  const period = z
    .enum(PERIODS)
    .default('mtd')
    .parse(query.period || undefined) as Period;
  return periodDates(period);
}

const rupees = (paise: number | string | null) => (Number(paise ?? 0) / 100).toFixed(2);

function sendCsv(reply: FastifyReply, name: string, csv: string) {
  return reply
    .header('content-type', 'text/csv; charset=utf-8')
    .header('content-disposition', `attachment; filename="${name}.csv"`)
    .header('cache-control', 'no-store')
    .send(csv);
}

export function registerAdminOverview(app: FastifyInstance, services: Services, staffOf: StaffOf) {
  const { sql } = services;

  // ------------------------------------------------------------------------------ dashboard
  app.get<{ Querystring: { period?: string; from?: string; to?: string } }>(
    '/admin/dashboard',
    async (request) => {
      staffOf(request);
      const { from, to } = range(request.query);
      return withService(sql, async (tx) => {
        const kpis = await platformKpis(tx, from, to);
        const pool = await poolStatus(tx);
        const [customers] = await tx<{ paying: number; active_paying: number; orgs: number }[]>`
          select (select count(*)::int from callingagex.organizations) as orgs,
                 (select count(distinct org_id)::int from callingagex.purchases where status = 'confirmed') as paying,
                 (select count(distinct p.org_id)::int from callingagex.purchases p
                   where p.status = 'confirmed' and exists (
                     select 1 from callingagex.calls c where c.org_id = p.org_id
                       and c.provider_created_at > now() - interval '30 days')) as active_paying`;
        // Last 30 days, one row per India date.
        const seriesFrom = addDaysIso(to, -29);
        const series = await tx`
          with days as (
            select d::date as day from generate_series(${seriesFrom}::date, ${to}::date, interval '1 day') d
          )
          select to_char(day, 'YYYY-MM-DD') as day,
                 coalesce((select sum(subtotal_paise) from callingagex.purchases p where p.status = 'confirmed'
                   and p.confirmed_at >= (day::timestamp at time zone 'Asia/Kolkata')
                   and p.confirmed_at < ((day + 1)::timestamp at time zone 'Asia/Kolkata')), 0)::bigint as sold_paise,
                 coalesce((select sum(revenue_paise) from callingagex.ledger_entries l
                   where l.entry_type in ('usage', 'deficit_recovery')
                   and l.created_at >= (day::timestamp at time zone 'Asia/Kolkata')
                   and l.created_at < ((day + 1)::timestamp at time zone 'Asia/Kolkata')), 0)::bigint as consumed_paise,
                 coalesce((select sum(s.billed_minutes) from callingagex.call_stats_hourly s
                   where s.hour_ist >= day and s.hour_ist < day + 1), 0)::int as minutes,
                 coalesce((select sum(s.attempted) from callingagex.call_stats_hourly s
                   where s.hour_ist >= day and s.hour_ist < day + 1), 0)::int as attempted,
                 coalesce((select sum(s.answered) from callingagex.call_stats_hourly s
                   where s.hour_ist >= day and s.hour_ist < day + 1), 0)::int as answered
          from days order by day`;
        const start = istStart(from);
        const end = istStart(addDaysIso(to, 1));
        // Sign-up funnel for organizations created in the period (each step counted once per org).
        const [funnel] = await tx`
          with o as (select id from callingagex.organizations where created_at >= ${start} and created_at < ${end})
          select (select count(*) from callingagex.profiles where created_at >= ${start} and created_at < ${end})::int as signed_up,
                 (select count(*) from o)::int as org_created,
                 (select count(*) from o where exists (select 1 from callingagex.agent_versions v
                    where v.org_id = o.id and v.status <> 'draft'))::int as agent_submitted,
                 (select count(*) from o where exists (select 1 from callingagex.agents a
                    where a.org_id = o.id and a.live_version_id is not null))::int as agent_live,
                 (select count(*) from o where exists (select 1 from callingagex.purchases p
                    where p.org_id = o.id and p.status = 'confirmed'))::int as paid,
                 (select count(*) from o where exists (select 1 from callingagex.campaigns k
                    where k.org_id = o.id and k.started_at is not null))::int as first_campaign`;
        const top = await tx`
          select o.id, o.name, sum(s.billed_minutes)::int as minutes, sum(s.attempted)::int as calls,
                 w.available_minutes
          from callingagex.call_stats_hourly s
          join callingagex.organizations o on o.id = s.org_id
          left join callingagex.wallets w on w.org_id = o.id
          where s.hour_ist >= ${addDaysIso(to, -29)}::date and s.hour_ist < ${addDaysIso(to, 1)}::date
          group by o.id, o.name, w.available_minutes order by 3 desc limit 10`;
        const [live] = await tx`
          select (select count(*)::int from callingagex.campaigns where status = 'running') as running_campaigns,
                 (select count(*)::int from callingagex.agent_lanes where active_chunk_id is not null) as active_lanes,
                 (select count(*)::int from callingagex.calls where provider_created_at > now() - interval '15 minutes') as calls_15m`;
        const alerts = await tx`
          select id, key, severity, title, body, first_seen, last_seen, acknowledged_at
          from callingagex.staff_alerts where resolved_at is null
          order by case severity when 'critical' then 0 when 'warning' then 1 else 2 end, first_seen`;
        return {
          range: { from, to },
          kpis,
          pool,
          customers,
          series,
          funnel,
          top_customers: top,
          live,
          alerts,
        };
      });
    },
  );

  /** Work waiting, for the sidebar badges. Cheap: polled every minute. */
  app.get('/admin/nav-counts', async (request) => {
    staffOf(request);
    const [row] = await withService(
      sql,
      (tx) => tx`
      select (select count(*)::int from callingagex.agent_setup_tasks where status in ('open', 'in_progress')) as agent_setup,
             (select count(*)::int from callingagex.calls where billing_state = 'review') as billing_review,
             (select count(*)::int from callingagex.purchase_requests where status = 'open') as purchase_requests,
             (select count(*)::int from callingagex.purchases where status = 'pending') as pending_purchases,
             (select count(*)::int from callingagex.support_requests where status = 'open') as support,
             (select count(*)::int from callingagex.sales_leads where status = 'new') as leads,
             (select count(*)::int from callingagex.payment_orders where status = 'review') as payments_review,
             (select count(*)::int from callingagex.staff_alerts where resolved_at is null and severity <> 'info') as alerts`,
    );
    return row;
  });

  // ------------------------------------------------------------------------------ alerts
  app.get<{ Querystring: { include_resolved?: string } }>('/admin/alerts', async (request) => {
    staffOf(request);
    const all = request.query.include_resolved === 'true';
    const alerts = await withService(
      sql,
      (tx) => tx`
      select a.id, a.key, a.severity, a.title, a.body, a.first_seen, a.last_seen, a.notified_at,
             a.resolved_at, a.acknowledged_at, p.email as acknowledged_by_email
      from callingagex.staff_alerts a left join callingagex.profiles p on p.id = a.acknowledged_by
      ${all ? tx`` : tx`where a.resolved_at is null`}
      order by a.first_seen desc limit 200`,
    );
    return { alerts };
  });

  /** Re-checks every alert condition now (the worker also does this every 5 minutes). */
  app.get('/admin/alerts/preview', async (request) => {
    staffOf(request);
    return { conditions: await withService(sql, (tx) => evaluateAlerts(tx)) };
  });

  app.post<{ Params: { id: string } }>('/admin/alerts/:id/acknowledge', async (request) => {
    const staff = staffOf(request);
    const id = parseId(request.params.id, 'Alert');
    const [row] = await withService(
      sql,
      (tx) => tx`
      update callingagex.staff_alerts set acknowledged_by = ${staff.auth.userId}, acknowledged_at = now()
      where id = ${id} and resolved_at is null returning id`,
    );
    if (!row) throw new AppError('not_found', 'Alert not found or already resolved');
    return { ok: true };
  });

  // ------------------------------------------------------------------------------ search (⌘K)
  app.get<{ Querystring: { q?: string } }>(
    '/admin/search',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request) => {
      staffOf(request);
      const q = z
        .string()
        .trim()
        .min(2)
        .max(100)
        .parse(request.query.q ?? '');
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const digits = q.replace(/\D/g, '');
      const uuid = z.string().uuid().safeParse(q).success ? q : null;
      return withService(sql, async (tx) => {
        const orgs = await tx`
          select id, name, status from callingagex.organizations
          where name ilike ${like} or slug ilike ${like} or gstin ilike ${like} ${uuid ? tx`or id = ${uuid}` : tx``}
          order by created_at desc limit 8`;
        const users = await tx`
          select id, email, full_name from callingagex.profiles
          where email ilike ${like} or full_name ilike ${like} ${uuid ? tx`or id = ${uuid}` : tx``}
          ${digits.length >= 6 ? tx`or phone like ${`%${digits}%`}` : tx``}
          order by created_at desc limit 8`;
        const purchases = await tx`
          select p.id, p.receipt_number, p.status, p.total_paise, o.name as org_name, p.org_id
          from callingagex.purchases p join callingagex.organizations o on o.id = p.org_id
          where p.receipt_number ilike ${like} or p.payment_reference ilike ${like} ${uuid ? tx`or p.id = ${uuid}` : tx``}
          order by p.created_at desc limit 8`;
        const calls =
          digits.length >= 6 || uuid
            ? await tx`
          select c.id, c.to_number, c.status, c.provider_created_at, o.name as org_name, c.org_id
          from callingagex.calls c join callingagex.organizations o on o.id = c.org_id
          where ${digits.length >= 6 ? tx`c.to_number like ${`%${digits}%`}` : tx`false`}
             ${uuid ? tx`or c.id = ${uuid}` : tx``}
          order by c.provider_created_at desc limit 8`
            : [];
        const campaigns = await tx`
          select k.id, k.name, k.status, o.name as org_name, k.org_id
          from callingagex.campaigns k join callingagex.organizations o on o.id = k.org_id
          where k.name ilike ${like} ${uuid ? tx`or k.id = ${uuid}` : tx``}
          order by k.created_at desc limit 8`;
        return { orgs, users, purchases, calls, campaigns };
      });
    },
  );

  // ------------------------------------------------------------------------------ provider pool
  app.get('/admin/pool', async (request) => {
    staffOf(request);
    return withService(sql, async (tx) => ({
      status: await poolStatus(tx),
      entries: await tx`
        select e.id, e.balance_minutes, e.note, e.recorded_at, p.email as recorded_by_email
        from callingagex.provider_pool_entries e
        left join callingagex.profiles p on p.id = e.recorded_by
        order by e.recorded_at desc limit 50`,
    }));
  });

  app.post('/admin/pool/entries', async (request, reply) => {
    const staff = staffOf(request, 'pool.manage');
    const body = z
      .object({
        balance_minutes: z.number().int().min(0).max(100_000_000),
        note: z.string().trim().max(500).optional(),
      })
      .strict()
      .parse(request.body ?? {});
    const entry = await withService(sql, async (tx) => {
      const [row] = await tx`
        insert into callingagex.provider_pool_entries (provider_account_id, balance_minutes, note, recorded_by)
        select id, ${body.balance_minutes}, ${body.note ?? null}, ${staff.auth.userId}
        from callingagex.provider_accounts where is_default
        returning id, balance_minutes, recorded_at`;
      if (!row) throw new AppError('conflict', 'No default provider account is configured.');
      await writeAudit(tx, request, {
        actorType: 'staff',
        actorUserId: staff.auth.userId,
        action: 'pool.balance_recorded',
        targetType: 'provider_pool_entry',
        targetId: row.id,
        after: { balance_minutes: body.balance_minutes, note: body.note ?? null },
      });
      return row;
    });
    return reply.status(201).send({ entry });
  });

  // ------------------------------------------------------------------------------ org notes & tags
  app.get<{ Params: { id: string } }>('/admin/orgs/:id/notes', async (request) => {
    staffOf(request);
    const id = parseId(request.params.id, 'Organization');
    return withService(sql, async (tx) => ({
      notes: await tx`
        select n.id, n.body, n.created_at, p.email as author_email
        from callingagex.org_notes n left join callingagex.profiles p on p.id = n.author_id
        where n.org_id = ${id} order by n.created_at desc limit 100`,
      tags:
        (
          await tx<{ tags: string[] }[]>`
        select tags from callingagex.org_staff_tags where org_id = ${id}`
        )[0]?.tags ?? [],
    }));
  });

  app.post<{ Params: { id: string } }>('/admin/orgs/:id/notes', async (request, reply) => {
    const staff = staffOf(request, 'users.support');
    const id = parseId(request.params.id, 'Organization');
    const { body } = z
      .object({ body: z.string().trim().min(1).max(5000) })
      .strict()
      .parse(request.body ?? {});
    const note = await withService(sql, async (tx) => {
      const [row] = await tx`
        insert into callingagex.org_notes (org_id, author_id, body)
        select id, ${staff.auth.userId}, ${body} from callingagex.organizations where id = ${id}
        returning id, body, created_at`;
      if (!row) throw new AppError('not_found', 'Organization not found');
      await writeAudit(tx, request, {
        actorType: 'staff',
        actorUserId: staff.auth.userId,
        orgId: id,
        action: 'org.note_added',
        targetType: 'org_note',
        targetId: row.id,
      });
      return row;
    });
    return reply.status(201).send({ note });
  });

  app.put<{ Params: { id: string } }>('/admin/orgs/:id/tags', async (request) => {
    const staff = staffOf(request, 'users.support');
    const id = parseId(request.params.id, 'Organization');
    const { tags } = z
      .object({
        tags: z
          .array(
            z
              .string()
              .trim()
              .toLowerCase()
              .regex(/^[a-z0-9][a-z0-9 -]{0,29}$/),
          )
          .max(20),
      })
      .strict()
      .parse(request.body ?? {});
    const unique = [...new Set(tags)];
    return withService(sql, async (tx) => {
      const [org] = await tx`select id from callingagex.organizations where id = ${id}`;
      if (!org) throw new AppError('not_found', 'Organization not found');
      const [before] = await tx<{ tags: string[] }[]>`
        select tags from callingagex.org_staff_tags where org_id = ${id}`;
      await tx`
        insert into callingagex.org_staff_tags (org_id, tags, updated_by)
        values (${id}, ${tx.array(unique)}::text[], ${staff.auth.userId})
        on conflict (org_id) do update set tags = excluded.tags, updated_by = excluded.updated_by, updated_at = now()`;
      await writeAudit(tx, request, {
        actorType: 'staff',
        actorUserId: staff.auth.userId,
        orgId: id,
        action: 'org.tags_changed',
        targetType: 'organization',
        targetId: id,
        before: { tags: before?.tags ?? [] },
        after: { tags: unique },
      });
      return { tags: unique };
    });
  });

  // ------------------------------------------------------------------------------ reports
  app.get<{
    Params: { report: string };
    Querystring: { period?: string; from?: string; to?: string; format?: string };
  }>('/admin/reports/:report', async (request, reply) => {
    staffOf(request, 'reports.view');
    const report = z
      .enum(['revenue', 'gst-register', 'usage', 'margin', 'liability', 'customers'])
      .parse(request.params.report);
    const { from, to } = range(request.query);
    const asCsv = request.query.format === 'csv';
    const start = istStart(from);
    const end = istStart(addDaysIso(to, 1));
    const name = `${report}_${from}_${to}`;

    return withService(sql, async (tx) => {
      if (report === 'revenue') {
        const rows = await tx<Record<string, string>[]>`
          select to_char(confirmed_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as day,
                 count(*)::int as purchases, sum(minutes)::bigint as minutes,
                 sum(subtotal_paise)::bigint as subtotal_paise, sum(cgst_paise)::bigint as cgst_paise,
                 sum(sgst_paise)::bigint as sgst_paise, sum(igst_paise)::bigint as igst_paise,
                 sum(total_paise)::bigint as total_paise
          from callingagex.purchases
          where status = 'confirmed' and confirmed_at >= ${start} and confirmed_at < ${end}
          group by 1 order by 1`;
        if (asCsv)
          return sendCsv(
            reply,
            name,
            toCsv(
              [
                'Date',
                'Purchases',
                'Minutes',
                'Taxable value (₹)',
                'CGST (₹)',
                'SGST (₹)',
                'IGST (₹)',
                'Total (₹)',
              ],
              rows.map((r) => [
                r.day,
                r.purchases,
                r.minutes,
                rupees(r.subtotal_paise!),
                rupees(r.cgst_paise!),
                rupees(r.sgst_paise!),
                rupees(r.igst_paise!),
                rupees(r.total_paise!),
              ]),
            ),
          );
        return { range: { from, to }, rows };
      }

      if (report === 'gst-register') {
        const rows = await tx<Record<string, string | null>[]>`
          select receipt_number, to_char(confirmed_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as date,
                 buyer_snapshot->>'name' as buyer_name, buyer_snapshot->>'gstin' as buyer_gstin,
                 buyer_snapshot->>'state_code' as buyer_state, gst_type, minutes,
                 subtotal_paise, cgst_paise, sgst_paise, igst_paise, total_paise,
                 payment_method, payment_reference
          from callingagex.purchases
          where status = 'confirmed' and confirmed_at >= ${start} and confirmed_at < ${end}
          order by confirmed_at, receipt_number`;
        if (asCsv)
          return sendCsv(
            reply,
            name,
            toCsv(
              [
                'Receipt no.',
                'Date',
                'Buyer',
                'Buyer GSTIN',
                'Buyer state code',
                'GST type',
                'Minutes',
                'Taxable value (₹)',
                'CGST (₹)',
                'SGST (₹)',
                'IGST (₹)',
                'Total (₹)',
                'Payment method',
                'Payment reference',
              ],
              rows.map((r) => [
                r.receipt_number,
                r.date,
                r.buyer_name,
                r.buyer_gstin,
                r.buyer_state,
                r.gst_type,
                r.minutes,
                rupees(r.subtotal_paise!),
                rupees(r.cgst_paise!),
                rupees(r.sgst_paise!),
                rupees(r.igst_paise!),
                rupees(r.total_paise!),
                r.payment_method,
                r.payment_reference,
              ]),
            ),
          );
        return { range: { from, to }, rows };
      }

      if (report === 'usage') {
        const rows = await tx<Record<string, string>[]>`
          select o.id as org_id, o.name as org_name, sum(s.attempted)::int as calls,
                 sum(s.answered)::int as answered, sum(s.billed_minutes)::bigint as minutes,
                 sum(s.talk_seconds)::bigint as talk_seconds
          from callingagex.call_stats_hourly s join callingagex.organizations o on o.id = s.org_id
          where s.hour_ist >= ${from}::date and s.hour_ist < ${addDaysIso(to, 1)}::date
          group by 1, 2 order by minutes desc`;
        if (asCsv)
          return sendCsv(
            reply,
            name,
            toCsv(
              [
                'Organization',
                'Calls',
                'Answered',
                'Answer rate',
                'Billed minutes',
                'Talk time (min)',
              ],
              rows.map((r) => [
                r.org_name,
                r.calls,
                r.answered,
                Number(r.calls)
                  ? `${Math.round((Number(r.answered) / Number(r.calls)) * 100)}%`
                  : '',
                r.minutes,
                Math.round(Number(r.talk_seconds) / 60),
              ]),
            ),
          );
        return { range: { from, to }, rows };
      }

      if (report === 'margin') {
        const [cost] = await tx<{ cost: number }[]>`
          select coalesce((select cost_per_minute_paise from callingagex.provider_accounts where is_default), 250)::int as cost`;
        const rows = await tx<Record<string, string>[]>`
          select o.id as org_id, o.name as org_name,
                 coalesce(sum(l.revenue_paise) filter (where l.entry_type in ('usage', 'deficit_recovery')), 0)::bigint as revenue_paise,
                 coalesce(sum(l.cost_paise), 0)::bigint as ledger_cost_paise,
                 coalesce(sum(l.minutes) filter (where l.entry_type = 'usage'), 0)::bigint as minutes,
                 coalesce((select sum(ceil(c.duration_seconds / 60.0)) from callingagex.calls c
                   where c.org_id = o.id and c.billing_state = 'internal' and c.status = 'answered'
                     and c.provider_created_at >= ${start} and c.provider_created_at < ${end}), 0)::bigint as internal_minutes
          from callingagex.organizations o
          left join callingagex.ledger_entries l on l.org_id = o.id and l.created_at >= ${start} and l.created_at < ${end}
          group by 1, 2`;
        const out = rows
          .map((r) => {
            const revenue = Number(r.revenue_paise);
            const providerCost =
              Number(r.ledger_cost_paise) + Number(r.internal_minutes) * cost!.cost;
            return {
              org_id: r.org_id,
              org_name: r.org_name,
              minutes: Number(r.minutes),
              internal_minutes: Number(r.internal_minutes),
              revenue_paise: revenue,
              provider_cost_paise: providerCost,
              margin_paise: revenue - providerCost,
            };
          })
          .filter((r) => r.revenue_paise || r.provider_cost_paise)
          .sort((a, b) => b.revenue_paise - a.revenue_paise);
        if (asCsv)
          return sendCsv(
            reply,
            name,
            toCsv(
              [
                'Organization',
                'Billed minutes',
                'Internal minutes',
                'Revenue (₹)',
                'Provider cost (₹)',
                'Margin (₹)',
                'Margin %',
              ],
              out.map((r) => [
                r.org_name,
                r.minutes,
                r.internal_minutes,
                rupees(r.revenue_paise),
                rupees(r.provider_cost_paise),
                rupees(r.margin_paise),
                r.revenue_paise ? `${Math.round((r.margin_paise / r.revenue_paise) * 100)}%` : '',
              ]),
            ),
          );
        return { range: { from, to }, rows: out };
      }

      if (report === 'liability') {
        const rows = await tx<Record<string, string>[]>`
          select o.id as org_id, o.name as org_name, w.available_minutes, w.held_minutes, w.deficit_minutes,
                 coalesce((select sum(minutes_remaining) from callingagex.minute_lots l where l.org_id = o.id), 0)::bigint as unused_minutes,
                 coalesce((select sum(minutes_remaining::bigint * rate_paise) from callingagex.minute_lots l where l.org_id = o.id), 0)::bigint as unused_value_paise,
                 (select max(c.provider_created_at) from callingagex.calls c where c.org_id = o.id) as last_call_at
          from callingagex.organizations o join callingagex.wallets w on w.org_id = o.id
          where w.available_minutes <> 0 or w.held_minutes <> 0 or w.deficit_minutes <> 0
          order by unused_value_paise desc`;
        if (asCsv)
          return sendCsv(
            reply,
            `liability_${to}`,
            toCsv(
              [
                'Organization',
                'Available',
                'Held',
                'Deficit',
                'Unused minutes',
                'Unused value (₹)',
                'Last call',
              ],
              rows.map((r) => [
                r.org_name,
                r.available_minutes,
                r.held_minutes,
                r.deficit_minutes,
                r.unused_minutes,
                rupees(r.unused_value_paise!),
                r.last_call_at ? new Date(r.last_call_at).toISOString() : '',
              ]),
            ),
          );
        return { pool: await poolStatus(tx), rows };
      }

      // customers: weekly sign-ups and conversion
      const rows = await tx<Record<string, string>[]>`
        with weeks as (
          select date_trunc('week', d)::date as week
          from generate_series(${from}::date, ${to}::date, interval '1 week') d
          union select date_trunc('week', ${to}::date)::date
        ), o as (
          select id, (created_at at time zone 'Asia/Kolkata')::date as created from callingagex.organizations
        )
        select to_char(w.week, 'YYYY-MM-DD') as week,
               (select count(*) from callingagex.profiles p
                  where (p.created_at at time zone 'Asia/Kolkata')::date >= w.week
                    and (p.created_at at time zone 'Asia/Kolkata')::date < w.week + 7)::int as signups,
               (select count(*) from o where o.created >= w.week and o.created < w.week + 7)::int as orgs,
               (select count(*) from o where o.created >= w.week and o.created < w.week + 7
                  and exists (select 1 from callingagex.agents a where a.org_id = o.id and a.live_version_id is not null))::int as agent_live,
               (select count(*) from o where o.created >= w.week and o.created < w.week + 7
                  and exists (select 1 from callingagex.purchases p where p.org_id = o.id and p.status = 'confirmed'))::int as paid,
               (select count(*) from o where o.created >= w.week and o.created < w.week + 7
                  and exists (select 1 from callingagex.campaigns k where k.org_id = o.id and k.started_at is not null))::int as launched
        from weeks w order by w.week`;
      if (asCsv)
        return sendCsv(
          reply,
          name,
          toCsv(
            [
              'Week starting',
              'Sign-ups',
              'Organizations',
              'Agent live',
              'Paid',
              'Launched a campaign',
            ],
            rows.map((r) => [r.week, r.signups, r.orgs, r.agent_live, r.paid, r.launched]),
          ),
        );
      return { range: { from, to }, rows };
    });
  });
}

export function registerAdminLeads(app: FastifyInstance, services: Services, staffOf: StaffOf) {
  const { sql } = services;
  const statuses = ['new', 'contacted', 'qualified', 'won', 'lost', 'spam'] as const;

  app.get<{ Querystring: { status?: string } }>('/admin/leads', async (request) => {
    staffOf(request);
    const status = z
      .enum(statuses)
      .optional()
      .parse(request.query.status || undefined);
    const leads = await withService(
      sql,
      (tx) => tx`
      select l.id, l.name, l.email, l.phone, l.company, l.use_case, l.monthly_minutes, l.message,
             l.source_page, l.language, l.status, l.staff_notes, l.created_at, l.updated_at,
             p.email as assignee_email
      from callingagex.sales_leads l left join callingagex.profiles p on p.id = l.assignee
      ${status ? tx`where l.status = ${status}` : tx`where l.status not in ('won', 'lost', 'spam')`}
      order by l.created_at desc limit 300`,
    );
    return { leads };
  });

  app.patch<{ Params: { id: string } }>('/admin/leads/:id', async (request) => {
    const staff = staffOf(request);
    const id = parseId(request.params.id, 'Lead');
    const body = z
      .object({
        status: z.enum(statuses).optional(),
        staff_notes: z.string().max(5000).nullable().optional(),
        assign_to_me: z.boolean().optional(),
      })
      .strict()
      .parse(request.body ?? {});
    return withService(sql, async (tx) => {
      const [before] = await tx<{ status: string }[]>`
        select status from callingagex.sales_leads where id = ${id}`;
      if (!before) throw new AppError('not_found', 'Lead not found');
      const [row] = await tx`
        update callingagex.sales_leads
           set status = ${body.status ?? tx`status`},
               staff_notes = ${body.staff_notes === undefined ? tx`staff_notes` : body.staff_notes},
               assignee = ${body.assign_to_me ? staff.auth.userId : tx`assignee`}
         where id = ${id} returning id, status`;
      if (body.status && body.status !== before.status) {
        await writeAudit(tx, request, {
          actorType: 'staff',
          actorUserId: staff.auth.userId,
          action: 'lead.status_changed',
          targetType: 'sales_lead',
          targetId: id,
          before: { status: before.status },
          after: { status: body.status },
        });
      }
      return { lead: row };
    });
  });
}

export function registerAdminEntitlements(
  app: FastifyInstance,
  services: Services,
  staffOf: StaffOf,
) {
  const { sql } = services;
  app.get<{ Params: { id: string } }>('/admin/orgs/:id/entitlements', async (request) => {
    staffOf(request);
    const id = parseId(request.params.id, 'Organization');
    const [row] = await withService(
      sql,
      (tx) => tx<{ api_access: boolean; manual: boolean | null }[]>`
        select callingagex.org_api_access(${id}) as api_access,
               (select api_access from callingagex.org_entitlements where org_id = ${id}) as manual`,
    );
    return { api_access: row!.api_access, manual_api_access: row!.manual ?? false };
  });

  app.put<{ Params: { id: string } }>('/admin/orgs/:id/entitlements', async (request) => {
    const staff = staffOf(request, 'orgs.entitlements');
    const id = parseId(request.params.id, 'Organization');
    const body = z
      .object({ api_access: z.boolean(), reason: z.string().trim().min(5).max(500) })
      .strict()
      .parse(request.body ?? {});
    return withService(sql, async (tx) => {
      const [org] = await tx`select id from callingagex.organizations where id = ${id}`;
      if (!org) throw new AppError('not_found', 'Organization not found');
      const [before] = await tx<{ api_access: boolean }[]>`
        select api_access from callingagex.org_entitlements where org_id = ${id}`;
      await tx`
        insert into callingagex.org_entitlements (org_id, api_access, updated_by)
        values (${id}, ${body.api_access}, ${staff.auth.userId})
        on conflict (org_id) do update set api_access = excluded.api_access,
          updated_by = excluded.updated_by, updated_at = now()`;
      await writeAudit(tx, request, {
        actorType: 'staff',
        actorUserId: staff.auth.userId,
        orgId: id,
        action: 'org.api_access_changed',
        targetType: 'organization',
        targetId: id,
        reason: body.reason,
        before: { api_access: before?.api_access ?? false },
        after: { api_access: body.api_access },
      });
      const [now] = await tx<
        { enabled: boolean }[]
      >`select callingagex.org_api_access(${id}) as enabled`;
      return { api_access: now!.enabled, manual_api_access: body.api_access };
    });
  });
}
