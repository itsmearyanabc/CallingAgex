import { withService, withUser, type Tx } from '@agex/db';
import { AppError } from '@agex/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../auth/hooks';
import { parseId, requireAuth } from '../lib/request';
import type { Services } from '../services';
import { campaignProgress } from './campaigns';
import { inOrg } from './orgs';

const ZERO = '00000000-0000-0000-0000-000000000000';
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Today's date in India, as YYYY-MM-DD. */
function todayIST(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Totals from the hourly rollup for [from, to) in India dates, optionally filtered. */
async function totals(
  tx: Tx,
  orgId: string,
  from: string,
  to: string,
  agent: string | null,
  campaign: string | null,
) {
  const [row] = await tx<
    {
      attempted: number;
      answered: number;
      no_answer: number;
      busy: number;
      failed: number;
      talk: number;
      minutes: number;
    }[]
  >`
    select coalesce(sum(attempted), 0)::int as attempted, coalesce(sum(answered), 0)::int as answered,
           coalesce(sum(no_answer), 0)::int as no_answer, coalesce(sum(busy), 0)::int as busy,
           coalesce(sum(failed), 0)::int as failed, coalesce(sum(talk_seconds), 0)::int as talk,
           coalesce(sum(billed_minutes), 0)::int as minutes
    from callingagex.call_stats_hourly
    where org_id = ${orgId} and hour_ist >= ${from}::date and hour_ist < ${to}::date
      ${agent ? tx`and agent_key = ${agent}` : tx``}
      ${campaign ? tx`and campaign_key = ${campaign}` : tx``}`;
  const r = row!;
  return {
    attempted: r.attempted,
    answered: r.answered,
    no_answer: r.no_answer,
    busy: r.busy,
    failed: r.failed,
    answer_rate: r.attempted ? r.answered / r.attempted : null,
    avg_talk_seconds: r.answered ? Math.round(r.talk / r.answered) : null,
    minutes: r.minutes,
  };
}

async function dailySeries(
  tx: Tx,
  orgId: string,
  from: string,
  to: string,
  agent: string | null,
  campaign: string | null,
) {
  const rows = await tx<
    {
      day: string;
      answered: number;
      no_answer: number;
      busy: number;
      failed: number;
      minutes: number;
    }[]
  >`
    select to_char(d, 'YYYY-MM-DD') as day,
           coalesce(sum(s.answered), 0)::int as answered, coalesce(sum(s.no_answer), 0)::int as no_answer,
           coalesce(sum(s.busy), 0)::int as busy, coalesce(sum(s.failed), 0)::int as failed,
           coalesce(sum(s.billed_minutes), 0)::int as minutes
    from generate_series(${from}::date, ${to}::date - 1, interval '1 day') as d
    left join callingagex.call_stats_hourly s
      on s.org_id = ${orgId} and s.hour_ist >= d and s.hour_ist < d + interval '1 day'
      ${agent ? tx`and s.agent_key = ${agent}` : tx``}
      ${campaign ? tx`and s.campaign_key = ${campaign}` : tx``}
    group by d order by d`;
  return rows;
}

export const dashboardRoutes: FastifyPluginAsync<{ services: Services }> = async (
  app,
  { services },
) => {
  const { sql } = services;
  app.addHook('preHandler', authenticate(services.verifyToken));

  /** Everything on the dashboard in one request. */
  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/dashboard', async (request) => {
    const ctx = await inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'org.view' },
      async (_t, c) => c,
    );
    const today = todayIST();
    return withService(sql, async (tx) => {
      const [wallet] = await tx<
        { available_minutes: number; deficit_minutes: number; low: boolean }[]
      >`
        select w.available_minutes, w.deficit_minutes, w.available_minutes <= s.low_balance_minutes as low
        from callingagex.wallets w join callingagex.org_settings s on s.org_id = w.org_id where w.org_id = ${ctx.orgId}`;
      const todayTotals = await totals(tx, ctx.orgId, today, addDays(today, 1), null, null);
      const week = await totals(tx, ctx.orgId, addDays(today, -6), addDays(today, 1), null, null);
      const month = await totals(tx, ctx.orgId, addDays(today, -29), addDays(today, 1), null, null);
      const series = await dailySeries(
        tx,
        ctx.orgId,
        addDays(today, -13),
        addDays(today, 1),
        null,
        null,
      );
      const active = await tx<
        { id: string; name: string; status: string; blocked_reason: string | null }[]
      >`
        select id, name, status, blocked_reason from callingagex.campaigns
        where org_id = ${ctx.orgId} and status in ('running', 'scheduled', 'paused') order by started_at nulls last limit 5`;
      const activeWithProgress = [];
      for (const c of active)
        activeWithProgress.push({ ...c, progress: await campaignProgress(tx, c.id) });
      const recent = await tx`
        select id, to_number, status, duration_seconds, provider_created_at, summary,
               (select display_name from callingagex.agents a where a.id = c.agent_id) as agent_name
        from callingagex.calls c where org_id = ${ctx.orgId} order by provider_created_at desc limit 8`;
      return {
        wallet,
        today: todayTotals,
        last_7_days: week,
        last_30_days: month,
        series,
        active_campaigns: activeWithProgress,
        live_campaigns: active.filter((c) => c.status === 'running').length,
        recent_calls: ctx.role === 'viewer' ? [] : recent,
      };
    });
  });

  /** Getting-started checklist, computed from real data. */
  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/onboarding', async (request) => {
    const ctx = await inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'org.view' },
      async (_t, c) => c,
    );
    const [row] = await withService(
      sql,
      (tx) => tx<Record<string, boolean>[]>`
      select (o.state_code is not null) as profile,
             exists (select 1 from callingagex.agents a where a.org_id = o.id and a.archived_at is null) as agent_created,
             exists (select 1 from callingagex.agents a where a.org_id = o.id and a.live_version_id is not null) as agent_live,
             exists (select 1 from callingagex.wallets w where w.org_id = o.id and w.lifetime_credited_minutes > 0) as minutes,
             exists (select 1 from callingagex.contacts c where c.org_id = o.id and c.deleted_at is null) as contacts,
             exists (select 1 from callingagex.campaigns k where k.org_id = o.id and k.started_at is not null) as campaign
      from callingagex.organizations o where o.id = ${ctx.orgId}`,
    );
    return { steps: row };
  });

  /** Analytics for a date range (India dates, inclusive), with the previous period for comparison. */
  app.get<{
    Params: { orgId: string };
    Querystring: { from?: string; to?: string; agent_id?: string; campaign_id?: string };
  }>('/orgs/:orgId/analytics', async (request) => {
    const today = todayIST();
    const from = day.optional().parse(request.query.from) ?? addDays(today, -29);
    const toInclusive = day.optional().parse(request.query.to) ?? today;
    const to = addDays(toInclusive, 1);
    const spanDays = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
    if (spanDays < 1 || spanDays > 366)
      throw new AppError('validation_failed', 'Choose a range of 1 to 366 days.');
    const agent = request.query.agent_id ? parseId(request.query.agent_id, 'Agent') : null;
    const campaign = request.query.campaign_id
      ? parseId(request.query.campaign_id, 'Campaign')
      : null;
    return inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'org.view' },
      async (tx, ctx) => {
        const current = await totals(tx, ctx.orgId, from, to, agent, campaign);
        const previous = await totals(
          tx,
          ctx.orgId,
          addDays(from, -spanDays),
          from,
          agent,
          campaign,
        );
        const series = await dailySeries(tx, ctx.orgId, from, to, agent, campaign);
        const heatmap = await tx<
          { dow: number; hour: number; attempted: number; answered: number }[]
        >`
          select extract(dow from hour_ist)::int as dow, extract(hour from hour_ist)::int as hour,
                 sum(attempted)::int as attempted, sum(answered)::int as answered
          from callingagex.call_stats_hourly
          where org_id = ${ctx.orgId} and hour_ist >= ${from}::date and hour_ist < ${to}::date
            ${agent ? tx`and agent_key = ${agent}` : tx``}
            ${campaign ? tx`and campaign_key = ${campaign}` : tx``}
          group by 1, 2`;
        const byCampaign = await tx`
          select s.campaign_key as id, coalesce(k.name, 'Not in a campaign') as name,
                 sum(s.attempted)::int as attempted, sum(s.answered)::int as answered,
                 sum(s.billed_minutes)::int as minutes,
                 case when sum(s.answered) > 0 then round(sum(s.talk_seconds) / sum(s.answered))::int end as avg_talk_seconds
          from callingagex.call_stats_hourly s
          left join callingagex.campaigns k on k.id = s.campaign_key
          where s.org_id = ${ctx.orgId} and s.hour_ist >= ${from}::date and s.hour_ist < ${to}::date
            ${agent ? tx`and s.agent_key = ${agent}` : tx``}
            ${campaign ? tx`and s.campaign_key = ${campaign}` : tx``}
          group by 1, 2 order by 3 desc limit 50`;
        const byAgent = await tx`
          select s.agent_key as id, coalesce(a.display_name, '—') as name,
                 sum(s.attempted)::int as attempted, sum(s.answered)::int as answered,
                 sum(s.billed_minutes)::int as minutes
          from callingagex.call_stats_hourly s
          left join callingagex.agents a on a.id = s.agent_key
          where s.org_id = ${ctx.orgId} and s.hour_ist >= ${from}::date and s.hour_ist < ${to}::date
            ${campaign ? tx`and s.campaign_key = ${campaign}` : tx``}
          group by 1, 2 order by 3 desc limit 50`;
        const campaigns =
          await tx`select id, name from callingagex.campaigns where org_id = ${ctx.orgId} order by created_at desc limit 100`;
        const agents =
          await tx`select id, display_name as name from callingagex.agents where org_id = ${ctx.orgId} and archived_at is null`;
        return {
          range: { from, to: toInclusive, days: spanDays },
          current,
          previous,
          series,
          heatmap,
          by_campaign: byCampaign.map((r) => ({ ...r, id: r.id === ZERO ? null : r.id })),
          by_agent: byAgent.map((r) => ({ ...r, id: r.id === ZERO ? null : r.id })),
          filters: { campaigns, agents },
        };
      },
    );
  });

  // ------------------------------------------------------------------------------ notifications
  app.get<{ Querystring: { org_id?: string } }>('/notifications', async (request) => {
    const auth = requireAuth(request);
    const orgId = request.query.org_id ? parseId(request.query.org_id, 'Organization') : null;
    return withUser(sql, auth.userId, async (tx) => {
      const items = await tx`
        select n.id, n.org_id, n.type, n.title, n.body, n.link, n.severity, n.created_at,
               exists (select 1 from callingagex.notification_reads r where r.notification_id = n.id and r.user_id = ${auth.userId}) as read
        from callingagex.notifications n
        where n.created_at > now() - interval '60 days' ${orgId ? tx`and n.org_id = ${orgId}` : tx``}
        order by n.created_at desc limit 30`;
      return { items, unread: items.filter((i) => !i.read).length };
    });
  });

  app.post('/notifications/read', async (request) => {
    const auth = requireAuth(request);
    const { ids } = z
      .object({ ids: z.array(z.string().uuid()).min(1).max(100) })
      .strict()
      .parse(request.body ?? {});
    return withUser(sql, auth.userId, async (tx) => {
      await tx`
        insert into callingagex.notification_reads (notification_id, user_id)
        select n.id, ${auth.userId} from callingagex.notifications n where n.id = any(${tx.array(ids)}::uuid[])
        on conflict do nothing`;
      return { ok: true };
    });
  });

  // ------------------------------------------------------------------------------ support
  app.post(
    '/support-requests',
    { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } },
    async (request, reply) => {
      const auth = requireAuth(request);
      const body = z
        .object({
          org_id: z.string().uuid().optional(),
          subject: z.string().trim().min(3).max(150),
          message: z.string().trim().min(5).max(5000),
          page_url: z.string().max(300).optional(),
        })
        .strict()
        .parse(request.body ?? {});
      const row = await withUser(sql, auth.userId, async (tx) => {
        const [r] = await tx`
        insert into callingagex.support_requests (org_id, user_id, email, subject, message, page_url)
        values (${body.org_id ?? null}, ${auth.userId}, ${auth.email}, ${body.subject}, ${body.message}, ${body.page_url ?? null})
        returning id, status, created_at`;
        return r;
      });
      return reply.status(201).send({ request: row });
    },
  );

  app.get('/support-requests', async (request) => {
    const auth = requireAuth(request);
    return withUser(sql, auth.userId, async (tx) => ({
      requests:
        await tx`select id, subject, status, created_at, updated_at from callingagex.support_requests order by created_at desc limit 20`,
    }));
  });
};
