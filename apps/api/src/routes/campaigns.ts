import { withService, type Tx } from '@agex/db';
import {
  toCsv,
  AppError,
  atLeast,
  CAMPAIGN_PURPOSES,
  COMPLIANCE_TEXT,
  COMPLIANCE_TEXT_VERSION,
  type OrgRole,
} from '@agex/shared';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../auth/hooks';
import { writeAudit } from '../lib/audit';
import { clientIp, decodeCursor, encodeCursor, parseId } from '../lib/request';
import type { Services } from '../services';
import { lockAgent, orgWrite } from './agents';
import { suppress } from './contacts';
import { inOrg, type OrgContext } from './orgs';

const time = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'Use HH:MM (24-hour)');

const campaignSchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    agent_id: z.string().uuid(),
    list_ids: z.array(z.string().uuid()).min(1).max(20),
    purpose: z.enum(CAMPAIGN_PURPOSES),
    schedule_start_at: z.string().datetime({ offset: true }).nullable().optional(),
    window_start: time.optional(),
    window_end: time.optional(),
    days_of_week: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
    est_minutes_per_call: z.number().int().min(1).max(10).optional(),
  })
  .strict();

const CAMPAIGN_COLUMNS = `id, agent_id, name, status, blocked_reason, purpose, source_list_ids, schedule_start_at,
  to_char(window_start, 'HH24:MI') as window_start, to_char(window_end, 'HH24:MI') as window_end, days_of_week,
  est_minutes_per_call, started_at, completed_at, stop_reason, created_at, updated_at`;

interface CampaignRow {
  id: string;
  org_id: string;
  agent_id: string;
  status: string;
  purpose: string;
  source_list_ids: string[];
  schedule_start_at: Date | null;
  est_minutes_per_call: number;
}

async function lockCampaign(tx: Tx, orgId: string, id: string): Promise<CampaignRow> {
  const [row] = await tx<CampaignRow[]>`
    select id, org_id, agent_id, status, purpose, source_list_ids, schedule_start_at, est_minutes_per_call
    from callingagex.campaigns where id = ${id} and org_id = ${orgId} for update`;
  if (!row) throw new AppError('not_found', 'Campaign not found');
  return row;
}

/** Audience preview: who would be called, who is skipped and why. */
async function audience(tx: Tx, orgId: string, listIds: string[]) {
  const [row] = await tx<
    { total: number; opted_out: number; suppressed: number; withdrawn: number; eligible: number }[]
  >`
    with phones as (
      select distinct on (c.phone_e164) c.phone_e164, c.opted_out_at, c.consent_status
      from callingagex.contact_list_members m
      join callingagex.contacts c on c.id = m.contact_id and c.deleted_at is null
      where m.org_id = ${orgId} and m.list_id = any(${tx.array(listIds)}::uuid[])
    ), flagged as (
      select p.*,
             exists (select 1 from callingagex.suppression_entries s
                      where s.phone_e164 = p.phone_e164 and (s.org_id = ${orgId} or s.org_id is null)) as on_dnc
      from phones p
    )
    select count(*)::int as total,
           count(*) filter (where opted_out_at is not null)::int as opted_out,
           count(*) filter (where opted_out_at is null and on_dnc)::int as suppressed,
           count(*) filter (where opted_out_at is null and not on_dnc and consent_status = 'withdrawn')::int as withdrawn,
           count(*) filter (where opted_out_at is null and not on_dnc and consent_status <> 'withdrawn')::int as eligible
    from flagged`;
  return row!;
}

export async function campaignProgress(tx: Tx, campaignId: string) {
  const counts = await tx<{ status: string; n: number }[]>`
    select status, count(*)::int as n from callingagex.campaign_recipients where campaign_id = ${campaignId} group by status`;
  const [usage] = await tx<{ minutes: number; calls: number; answered: number }[]>`
    select coalesce(sum(billed_minutes), 0)::int as minutes, count(*)::int as calls,
           count(*) filter (where status = 'answered')::int as answered
    from callingagex.calls where campaign_id = ${campaignId}`;
  const [chunk] = await tx`
    select status, numbers_count, provider_dispatched, provider_state, sent_at
    from callingagex.dispatch_chunks
    where campaign_id = ${campaignId} and status in ('prepared', 'sending', 'sent', 'provider_finished')
    order by seq desc limit 1`;
  const byStatus = Object.fromEntries(counts.map((c) => [c.status, c.n]));
  const total = counts.reduce((sum, c) => sum + c.n, 0);
  const done = [
    'answered',
    'no_answer',
    'busy',
    'failed',
    'no_result',
    'canceled',
    'skipped',
  ].reduce((sum, s) => sum + (byStatus[s] ?? 0), 0);
  return {
    counts: byStatus,
    total,
    done,
    minutes_used: usage!.minutes,
    calls: usage!.calls,
    answered: usage!.answered,
    current_batch: chunk ?? null,
  };
}

/** A request made by a person in the dashboard, or by an API key on that person's behalf. */
export type ActorContext = OrgContext & { apiKeyId?: string };

export type CampaignInput = z.infer<typeof campaignSchema>;

export async function createCampaign(tx: Tx, ctx: ActorContext, body: CampaignInput) {
  await lockAgent(tx, ctx.orgId, body.agent_id);
  const [lists] = await tx<{ n: number }[]>`
        select count(*)::int as n from callingagex.contact_lists
        where id = any(${tx.array(body.list_ids)}::uuid[]) and org_id = ${ctx.orgId} and archived_at is null`;
  if (lists!.n !== new Set(body.list_ids).size) throw new AppError('not_found', 'List not found');
  const [row] = await tx<{ id: string }[]>`
        insert into callingagex.campaigns (org_id, agent_id, name, purpose, source_list_ids, schedule_start_at,
          window_start, window_end, days_of_week, est_minutes_per_call, created_by)
        select ${ctx.orgId}, ${body.agent_id}, ${body.name}, ${body.purpose}, ${tx.array(body.list_ids)}::uuid[],
               ${body.schedule_start_at ?? null},
               coalesce(${body.window_start ?? null}::time, s.calling_window_start),
               coalesce(${body.window_end ?? null}::time, s.calling_window_end),
               ${tx.array(body.days_of_week ?? [1, 2, 3, 4, 5, 6])}::smallint[],
               ${body.est_minutes_per_call ?? 2}, ${ctx.auth.userId}
        from callingagex.org_settings s where s.org_id = ${ctx.orgId}
        returning id`;
  return row!;
}

/** Launches a draft campaign. `complianceVersion` is the consent statement the caller accepted. */
export async function launchCampaign(
  tx: Tx,
  request: FastifyRequest,
  ctx: ActorContext,
  id: string,
  complianceVersion: string,
  /** Our own voice engine places the calls (no link to an outside calling agent needed). */
  selfServe = false,
) {
  const c = await lockCampaign(tx, ctx.orgId, id);
  if (c.status !== 'draft') throw new AppError('conflict', 'This campaign was already launched.');
  const agent = await lockAgent(tx, ctx.orgId, c.agent_id);
  if (!agent.live_version_id || agent.paused_reason) {
    throw new AppError('conflict', 'The agent must be live (and not paused) to launch a campaign.');
  }
  const [link] = selfServe
    ? []
    : await tx<{ id: string; state: string | null }[]>`
        select id, state from callingagex.provider_agents where agent_id = ${c.agent_id} and unlinked_at is null`;
  if (!selfServe && (!link || link.state !== 'live')) {
    throw new AppError('service_unavailable', 'This agent is not available for calls right now.');
  }
  const [org] = await tx<{ promotional_allowed: boolean }[]>`
        select promotional_allowed from callingagex.organizations where id = ${ctx.orgId}`;
  if (c.purpose === 'promotional' && !org!.promotional_allowed) {
    throw new AppError(
      'forbidden',
      'Promotional campaigns need DLT registration. Contact support to enable them for your account.',
    );
  }

  await tx`
        insert into callingagex.campaign_recipients (org_id, campaign_id, contact_id, phone_e164, name, status, skip_reason)
        select ${ctx.orgId}, ${id}, x.id, x.phone_e164, x.name,
               case when x.opted_out_at is not null or x.on_dnc or x.consent_status = 'withdrawn' then 'skipped' else 'pending' end,
               case when x.opted_out_at is not null then 'opted_out'
                    when x.on_dnc then 'do_not_call'
                    when x.consent_status = 'withdrawn' then 'consent_withdrawn' end
        from (
          select distinct on (c.phone_e164) c.id, c.phone_e164, c.name, c.opted_out_at, c.consent_status,
                 exists (select 1 from callingagex.suppression_entries s
                          where s.phone_e164 = c.phone_e164 and (s.org_id = ${ctx.orgId} or s.org_id is null)) as on_dnc
          from callingagex.contact_list_members m
          join callingagex.contacts c on c.id = m.contact_id and c.deleted_at is null
          where m.org_id = ${ctx.orgId} and m.list_id = any(${tx.array(c.source_list_ids)}::uuid[])
          order by c.phone_e164, c.created_at
        ) x
        on conflict (campaign_id, phone_e164) do nothing`;
  const [counts] = await tx<{ pending: number }[]>`
        select count(*) filter (where status = 'pending')::int as pending
        from callingagex.campaign_recipients where campaign_id = ${id}`;
  if (counts!.pending === 0) throw new AppError('conflict', 'Nobody in these lists can be called.');

  const [minutes] = await tx<{ available: number; batch: number }[]>`
        select w.available_minutes as available, p.chunk_size as batch
        from callingagex.wallets w cross join callingagex.platform_settings p
        where w.org_id = ${ctx.orgId} and p.id = 1`;
  const needed = Math.min(counts!.pending, minutes!.batch) * c.est_minutes_per_call;
  if (minutes!.available < needed) {
    throw new AppError(
      'insufficient_minutes',
      `You need at least ${needed} minutes to start this campaign.`,
    );
  }

  const scheduled = c.schedule_start_at && c.schedule_start_at.getTime() > Date.now();
  await tx`
        update callingagex.campaigns
           set status = ${scheduled ? 'scheduled' : 'running'},
               started_at = ${scheduled ? null : tx`now()`},
               blocked_reason = null,
               compliance_ack = ${tx.json({
                 version: complianceVersion,
                 accepted_by: ctx.auth.userId,
                 accepted_at: new Date().toISOString(),
                 ip: clientIp(request),
                 ...(ctx.apiKeyId ? { api_key_id: ctx.apiKeyId } : {}),
               })}
         where id = ${id}`;
  if (link) {
    await tx`insert into callingagex.agent_lanes (provider_agent_id, org_id) values (${link.id}, ${ctx.orgId})
               on conflict (provider_agent_id) do update set next_action_at = least(agent_lanes.next_action_at, now())`;
  }
  await writeAudit(tx, request, {
    actorType: 'customer',
    actorUserId: ctx.auth.userId,
    orgId: ctx.orgId,
    action: 'campaign.launched',
    targetType: 'campaign',
    targetId: id,
    after: {
      recipients: counts!.pending,
      purpose: c.purpose,
      scheduled: Boolean(scheduled),
      ...(ctx.apiKeyId ? { api_key_id: ctx.apiKeyId } : {}),
    },
  });
  return { status: scheduled ? 'scheduled' : 'running', recipients: counts!.pending };
}

export async function controlCampaign(
  tx: Tx,
  request: FastifyRequest,
  ctx: ActorContext,
  id: string,
  action: 'pause' | 'resume' | 'stop',
) {
  const c = await lockCampaign(tx, ctx.orgId, id);
  if (action === 'pause') {
    if (!['running', 'scheduled'].includes(c.status))
      throw new AppError('conflict', 'Only running campaigns can be paused.');
    await tx`update callingagex.campaigns set status = 'paused' where id = ${id}`;
  } else if (action === 'resume') {
    if (c.status !== 'paused')
      throw new AppError('conflict', 'Only paused campaigns can be resumed.');
    await tx`update callingagex.campaigns set status = 'running', blocked_reason = null,
                   started_at = coalesce(started_at, now()) where id = ${id}`;
  } else {
    if (!['running', 'scheduled', 'paused'].includes(c.status))
      throw new AppError('conflict', 'This campaign is not active.');
    await tx`update callingagex.campaigns set status = 'stopped', stopped_by = ${ctx.auth.userId},
                   stop_reason = 'Stopped by customer', completed_at = now() where id = ${id}`;
    await tx`update callingagex.campaign_recipients set status = 'canceled', updated_at = now()
                   where campaign_id = ${id} and status = 'pending'`;
  }
  if (action !== 'resume') {
    // The engine stops the provider job; calls already in progress finish.
    await tx`update callingagex.dispatch_chunks set stop_requested = true
                   where campaign_id = ${id} and status in ('prepared', 'sending', 'sent')`;
  }
  await tx`update callingagex.agent_lanes set next_action_at = now()
                 where provider_agent_id = (select id from callingagex.provider_agents where agent_id = ${c.agent_id} and unlinked_at is null)`;
  await writeAudit(tx, request, {
    actorType: 'customer',
    actorUserId: ctx.auth.userId,
    orgId: ctx.orgId,
    action: `campaign.${action === 'stop' ? 'stopped' : action === 'pause' ? 'paused' : 'resumed'}`,
    targetType: 'campaign',
    targetId: id,
    ...(ctx.apiKeyId ? { after: { api_key_id: ctx.apiKeyId } } : {}),
  });
  return {
    status: action === 'pause' ? 'paused' : action === 'resume' ? 'running' : 'stopped',
  };
}

export const campaignRoutes: FastifyPluginAsync<{ services: Services }> = async (
  app,
  { services },
) => {
  const { sql } = services;
  app.addHook('preHandler', authenticate(services.verifyToken));

  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/campaigns', async (request) => {
    const ctx = await inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'org.view' },
      async (_t, c) => c,
    );
    return withService(sql, async (tx) => {
      const campaigns = await tx.unsafe<{ id: string }[]>(
        `select ${CAMPAIGN_COLUMNS}, (select display_name from callingagex.agents a where a.id = campaigns.agent_id) as agent_name
         from callingagex.campaigns where org_id = $1 order by created_at desc limit 200`,
        [ctx.orgId],
      );
      const withProgress = [];
      for (const c of campaigns)
        withProgress.push({ ...c, progress: await campaignProgress(tx, c.id) });
      return {
        campaigns: withProgress,
        compliance: { text: COMPLIANCE_TEXT, version: COMPLIANCE_TEXT_VERSION },
      };
    });
  });

  app.get<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/campaigns/:id',
    async (request) => {
      const id = parseId(request.params.id, 'Campaign');
      const ctx = await inOrg(
        services,
        request,
        request.params.orgId,
        { permission: 'org.view' },
        async (_t, c) => c,
      );
      return withService(sql, async (tx) => {
        const [campaign] = await tx.unsafe(
          `select ${CAMPAIGN_COLUMNS}, (select display_name from callingagex.agents a where a.id = campaigns.agent_id) as agent_name
         from callingagex.campaigns where id = $1 and org_id = $2`,
          [id, ctx.orgId],
        );
        if (!campaign) throw new AppError('not_found', 'Campaign not found');
        const audienceNow =
          campaign.status === 'draft'
            ? await audience(tx, ctx.orgId, campaign.source_list_ids as string[])
            : null;
        const [wallet] =
          await tx`select available_minutes from callingagex.wallets where org_id = ${ctx.orgId}`;
        const [settings] =
          await tx`select chunk_size from callingagex.platform_settings where id = 1`;
        return {
          campaign,
          progress: await campaignProgress(tx, id),
          audience: audienceNow,
          wallet_minutes: wallet?.available_minutes ?? 0,
          batch_size: settings?.chunk_size ?? 25,
          compliance: { text: COMPLIANCE_TEXT, version: COMPLIANCE_TEXT_VERSION },
        };
      });
    },
  );

  app.post<{ Params: { orgId: string } }>('/orgs/:orgId/campaigns', async (request, reply) => {
    const body = campaignSchema.parse(request.body ?? {});
    const campaign = await orgWrite(
      services,
      request,
      request.params.orgId,
      'campaigns.manage',
      (tx, ctx) => createCampaign(tx, ctx, body),
    );
    return reply.status(201).send({ campaign });
  });

  app.patch<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/campaigns/:id',
    async (request) => {
      const id = parseId(request.params.id, 'Campaign');
      const body = campaignSchema.partial().parse(request.body ?? {});
      return orgWrite(
        services,
        request,
        request.params.orgId,
        'campaigns.manage',
        async (tx, ctx) => {
          const c = await lockCampaign(tx, ctx.orgId, id);
          if (c.status !== 'draft')
            throw new AppError('conflict', 'Only draft campaigns can be edited.');
          if (body.agent_id) await lockAgent(tx, ctx.orgId, body.agent_id);
          await tx`
        update callingagex.campaigns set
          name = ${body.name ?? tx`name`},
          agent_id = ${body.agent_id ?? tx`agent_id`},
          purpose = ${body.purpose ?? tx`purpose`},
          source_list_ids = ${body.list_ids ? tx`${tx.array(body.list_ids)}::uuid[]` : tx`source_list_ids`},
          schedule_start_at = ${body.schedule_start_at === undefined ? tx`schedule_start_at` : body.schedule_start_at},
          window_start = ${body.window_start ? tx`${body.window_start}::time` : tx`window_start`},
          window_end = ${body.window_end ? tx`${body.window_end}::time` : tx`window_end`},
          days_of_week = ${body.days_of_week ? tx`${tx.array(body.days_of_week)}::smallint[]` : tx`days_of_week`},
          est_minutes_per_call = ${body.est_minutes_per_call ?? tx`est_minutes_per_call`}
        where id = ${id}`;
          return { updated: true };
        },
      );
    },
  );

  /** Launch: checks agent, purpose, consent confirmation and minutes, then builds the call list. */
  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/campaigns/:id/launch',
    async (request) => {
      const id = parseId(request.params.id, 'Campaign');
      const body = z
        .object({
          accept_compliance: z.literal(true),
          compliance_version: z.literal(COMPLIANCE_TEXT_VERSION),
        })
        .strict()
        .parse(request.body ?? {});
      return orgWrite(services, request, request.params.orgId, 'campaigns.manage', (tx, ctx) =>
        launchCampaign(tx, request, ctx, id, body.compliance_version, Boolean(services.telephony)),
      );
    },
  );

  const control =
    (action: 'pause' | 'resume' | 'stop') =>
    async (request: FastifyRequest<{ Params: { orgId: string; id: string } }>) => {
      const id = parseId(request.params.id, 'Campaign');
      return orgWrite(services, request, request.params.orgId, 'campaigns.manage', (tx, ctx) =>
        controlCampaign(tx, request, ctx, id, action),
      );
    };
  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/campaigns/:id/pause',
    control('pause'),
  );
  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/campaigns/:id/resume',
    control('resume'),
  );
  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/campaigns/:id/stop',
    control('stop'),
  );

  app.get<{
    Params: { orgId: string; id: string };
    Querystring: { status?: string; cursor?: string };
  }>('/orgs/:orgId/campaigns/:id/recipients', async (request) => {
    const id = parseId(request.params.id, 'Campaign');
    const status = z
      .string()
      .regex(/^[a-z_]+$/)
      .optional()
      .parse(request.query.status || undefined);
    const after = decodeCursor(request.query.cursor, z.string().regex(/^\+\d+$/));
    return inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'contacts.view' },
      async (tx, ctx) => {
        const rows = await tx<{ phone_e164: string }[]>`
          select r.phone_e164, r.name, r.status, r.skip_reason, r.attempts, r.updated_at,
                 c.id as call_id, c.duration_seconds, c.summary
          from callingagex.campaign_recipients r
          left join callingagex.calls c on c.id = r.best_call_id
          where r.campaign_id = ${id} and r.org_id = ${ctx.orgId}
            ${status ? tx`and r.status = ${status}` : tx``}
            ${after ? tx`and r.phone_e164 > ${after}` : tx``}
          order by r.phone_e164 limit 101`;
        const page = rows.slice(0, 100);
        return {
          items: page,
          next_cursor: rows.length > 100 ? encodeCursor(page[99]!.phone_e164) : null,
        };
      },
    );
  });

  // ------------------------------------------------------------------------------ calls
  app.get<{
    Params: { orgId: string };
    Querystring: { campaign_id?: string; status?: string; q?: string; cursor?: string };
  }>('/orgs/:orgId/calls', async (request) => {
    const campaignId = request.query.campaign_id
      ? parseId(request.query.campaign_id, 'Campaign')
      : null;
    const status = z
      .enum(['answered', 'no_answer', 'busy', 'failed'])
      .optional()
      .parse(request.query.status || undefined);
    const digits = (request.query.q ?? '').replace(/\D/g, '').slice(0, 15);
    const after = decodeCursor(
      request.query.cursor,
      z.object({ c: z.string(), i: z.string().uuid() }),
    );
    return inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'calls.view' },
      async (tx, ctx) => {
        const rows = await tx<{ id: string; provider_created_at: Date }[]>`
          select c.id, c.to_number, c.status, c.duration_seconds, c.billed_minutes, c.provider_created_at,
                 c.summary, c.campaign_id, c.agent_id, c.origin,
                 (select name from callingagex.campaigns k where k.id = c.campaign_id) as campaign_name,
                 (select display_name from callingagex.agents a where a.id = c.agent_id) as agent_name
          from callingagex.calls c
          where c.org_id = ${ctx.orgId}
            ${campaignId ? tx`and c.campaign_id = ${campaignId}` : tx``}
            ${status ? tx`and c.status = ${status}` : tx``}
            ${digits.length >= 3 ? tx`and c.to_number like ${`%${digits}%`}` : tx``}
            ${after ? tx`and (c.provider_created_at, c.id) < (${after.c}::timestamptz, ${after.i}::uuid)` : tx``}
          order by c.provider_created_at desc, c.id desc limit 51`;
        const page = rows.slice(0, 50);
        const last = page[page.length - 1];
        return {
          items: page,
          next_cursor:
            rows.length > 50 && last
              ? encodeCursor({ c: last.provider_created_at.toISOString(), i: last.id })
              : null,
        };
      },
    );
  });

  /** Call history as CSV (same filters as the list; newest first, up to 50,000 rows). */
  app.get<{
    Params: { orgId: string };
    Querystring: { campaign_id?: string; status?: string; from?: string; to?: string };
  }>(
    '/orgs/:orgId/calls/export',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const campaignId = request.query.campaign_id
        ? parseId(request.query.campaign_id, 'Campaign')
        : null;
      const status = z
        .enum(['answered', 'no_answer', 'busy', 'failed'])
        .optional()
        .parse(request.query.status || undefined);
      const isoDay = z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional();
      const from = isoDay.parse(request.query.from || undefined);
      const to = isoDay.parse(request.query.to || undefined);
      const rows = await inOrg(
        services,
        request,
        request.params.orgId,
        { permission: 'calls.view' },
        async (tx, ctx) => tx<
          {
            provider_created_at: Date;
            to_number: string;
            contact_name: string | null;
            campaign_name: string | null;
            agent_name: string | null;
            status: string;
            duration_seconds: number | null;
            billed_minutes: number;
            summary: string | null;
          }[]
        >`
          select c.provider_created_at, c.to_number, c.status, c.duration_seconds, c.billed_minutes, c.summary,
                 (select r.name from callingagex.campaign_recipients r where r.id = c.recipient_id) as contact_name,
                 (select name from callingagex.campaigns k where k.id = c.campaign_id) as campaign_name,
                 (select display_name from callingagex.agents a where a.id = c.agent_id) as agent_name
          from callingagex.calls c
          where c.org_id = ${ctx.orgId}
            ${campaignId ? tx`and c.campaign_id = ${campaignId}` : tx``}
            ${status ? tx`and c.status = ${status}` : tx``}
            ${from ? tx`and c.provider_created_at >= (${from}::date::timestamp at time zone 'Asia/Kolkata')` : tx``}
            ${to ? tx`and c.provider_created_at < ((${to}::date + 1)::timestamp at time zone 'Asia/Kolkata')` : tx``}
          order by c.provider_created_at desc, c.id desc limit 50000`,
      );
      const ist = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      });
      const csv = toCsv(
        [
          'Time (IST)',
          'Number',
          'Contact',
          'Campaign',
          'Agent',
          'Outcome',
          'Duration (s)',
          'Billed minutes',
          'Summary',
        ],
        rows.map((r) => [
          ist.format(r.provider_created_at).replace(',', ''),
          r.to_number,
          r.contact_name,
          r.campaign_name,
          r.agent_name,
          r.status,
          r.duration_seconds,
          r.billed_minutes,
          r.summary,
        ]),
        [1],
      );
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', 'attachment; filename="calls.csv"')
        .header('cache-control', 'no-store')
        .send(csv);
    },
  );

  app.get<{ Params: { orgId: string; id: string } }>('/orgs/:orgId/calls/:id', async (request) => {
    const id = parseId(request.params.id, 'Call');
    return inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'calls.view' },
      async (tx, ctx) => {
        const [call] = await tx`
        select c.id, c.to_number, c.status, c.duration_seconds, c.billed_minutes, c.provider_created_at,
               c.summary, c.transcript, c.transcript_state, c.campaign_id, c.agent_id, c.origin,
               (select name from callingagex.campaigns k where k.id = c.campaign_id) as campaign_name,
               (select display_name from callingagex.agents a where a.id = c.agent_id) as agent_name,
               (select r.name from callingagex.campaign_recipients r where r.id = c.recipient_id) as contact_name
        from callingagex.calls c where c.id = ${id} and c.org_id = ${ctx.orgId}`;
        if (!call) throw new AppError('not_found', 'Call not found');
        const [settings] = await tx<{ min_role: OrgRole }[]>`
        select transcript_min_role as min_role from callingagex.org_settings where org_id = ${ctx.orgId}`;
        const canReadTranscript = atLeast(ctx.role, settings!.min_role);
        const [optedOut] = await tx`
        select 1 from callingagex.suppression_entries where org_id = ${ctx.orgId} and phone_e164 = ${call.to_number}`;
        return {
          call: {
            ...call,
            transcript: canReadTranscript ? call.transcript : null,
            transcript_hidden: !canReadTranscript,
          },
          opted_out: Boolean(optedOut),
        };
      },
    );
  });

  /** "This person asked not to be called again." */
  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/calls/:id/opt-out',
    async (request) => {
      const id = parseId(request.params.id, 'Call');
      return orgWrite(services, request, request.params.orgId, 'calls.view', async (tx, ctx) => {
        const [call] = await tx<{ to_number: string }[]>`
        select to_number from callingagex.calls where id = ${id} and org_id = ${ctx.orgId}`;
        if (!call) throw new AppError('not_found', 'Call not found');
        await suppress(tx, ctx.orgId, call.to_number, 'opt_out', 'call', ctx.auth.userId);
        await writeAudit(tx, request, {
          actorType: 'customer',
          actorUserId: ctx.auth.userId,
          orgId: ctx.orgId,
          action: 'call.opt_out_marked',
          targetType: 'call',
          targetId: id,
        });
        return { opted_out: true };
      });
    },
  );
};
