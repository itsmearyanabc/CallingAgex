import { randomUUID } from 'node:crypto';
import { withService, type Tx } from '@agex/db';
import {
  AGENT_CONFIG_SCHEMA_VERSION,
  agentDraftSchema,
  agentSubmitSchema,
  AppError,
  JOBS,
  normalizeIndianPhone,
  type OrgPermission,
} from '@agex/shared';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../auth/hooks';
import { writeAudit } from '../lib/audit';
import { parseId } from '../lib/request';
import type { Services } from '../services';
import { inOrg, type OrgContext } from './orgs';

export const TEST_CALL_HOLD_MINUTES = 5;

/**
 * Checks membership/permission under RLS, then runs the change as the app role.
 * Agent changes span several tables (versions, setup queue, holds), so they run in one
 * service transaction, always scoped to the verified organization id.
 */
export async function orgWrite<T>(
  services: Services,
  request: FastifyRequest,
  rawOrgId: unknown,
  permission: OrgPermission,
  fn: (tx: Tx, ctx: OrgContext) => Promise<T>,
): Promise<T> {
  const ctx = await inOrg(
    services,
    request,
    rawOrgId,
    { permission, write: true },
    async (_tx, c) => c,
  );
  return withService(services.sql, (tx) => fn(tx, ctx));
}

interface AgentRow {
  id: string;
  org_id: string;
  status: string;
  live_version_id: string | null;
  pending_version_id: string | null;
  draft_version_id: string | null;
  paused_reason: string | null;
  archived_at: Date | null;
}

export async function lockAgent(tx: Tx, orgId: string, agentId: string): Promise<AgentRow> {
  const [agent] = await tx<AgentRow[]>`
    select id, org_id, status, live_version_id, pending_version_id, draft_version_id,
           paused_reason, archived_at
    from callingagex.agents where id = ${agentId} and org_id = ${orgId} for update`;
  if (!agent || agent.archived_at) throw new AppError('not_found', 'Agent not found');
  return agent;
}

export async function refreshStatus(tx: Tx, agentId: string): Promise<string> {
  const [row] = await tx<{ s: string }[]>`select callingagex.refresh_agent_status(${agentId}) as s`;
  return row!.s;
}

async function nextVersionNo(tx: Tx, agentId: string): Promise<number> {
  const [row] = await tx<{ n: number }[]>`
    select coalesce(max(version_no), 0) + 1 as n from callingagex.agent_versions where agent_id = ${agentId}`;
  return row!.n;
}

/** Agent limit: from the most recent confirmed purchase's plan, else the platform default. */
async function agentLimit(tx: Tx, orgId: string): Promise<number | null> {
  const [row] = await tx<{ plan_limit: number | null; default_limit: number }[]>`
    select (select (plan_snapshot->'features'->>'max_agents')::int
              from callingagex.purchases
             where org_id = ${orgId} and status = 'confirmed'
             order by confirmed_at desc limit 1) as plan_limit,
           (select default_max_agents from callingagex.platform_settings where id = 1) as default_limit`;
  if (!row) return null;
  return row.plan_limit ?? row.default_limit;
}

function minutesSinceMidnightIST(date = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return h * 60 + m;
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

export function insideWindow(start: string, end: string, now = new Date()): boolean {
  const t = minutesSinceMidnightIST(now);
  return t >= toMinutes(start) && t < toMinutes(end);
}

const AGENT_LIST_SQL = `
  select a.id, a.display_name, a.status, a.paused_reason, a.created_at, a.updated_at,
         coalesce(lv.config, dv.config, pv.config) as config,
         pv.status as pending_status, pv.staff_note as pending_note,
         pa.state as voice_state, pa.phone_number,
         (select max(t.created_at) from callingagex.test_calls t where t.agent_id = a.id) as last_test_call_at
  from callingagex.agents a
  left join callingagex.agent_versions lv on lv.id = a.live_version_id
  left join callingagex.agent_versions dv on dv.id = a.draft_version_id
  left join callingagex.agent_versions pv on pv.id = a.pending_version_id
  left join callingagex.provider_agents pa on pa.agent_id = a.id and pa.unlinked_at is null
  where a.org_id = $1 and a.archived_at is null`;

export const agentRoutes: FastifyPluginAsync<{ services: Services }> = async (
  app,
  { services },
) => {
  app.addHook('preHandler', authenticate(services.verifyToken));

  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/agent-templates', async (request) =>
    inOrg(services, request, request.params.orgId, { permission: 'org.view' }, async (tx) => {
      const templates = await tx`
        select id, use_case, language, name, description, config
        from callingagex.agent_templates order by sort_order`;
      return { templates };
    }),
  );

  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/agents', async (request) =>
    inOrg(services, request, request.params.orgId, { permission: 'org.view' }, async (tx, ctx) => {
      const agents = await tx.unsafe(`${AGENT_LIST_SQL} order by a.created_at`, [ctx.orgId]);
      const limit = await withService(services.sql, (s) => agentLimit(s, ctx.orgId));
      return { agents, limit };
    }),
  );

  app.get<{ Params: { orgId: string; id: string } }>('/orgs/:orgId/agents/:id', async (request) => {
    const id = parseId(request.params.id, 'Agent');
    return inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'org.view' },
      async (tx, ctx) => {
        const [agent] = await tx.unsafe(`${AGENT_LIST_SQL} and a.id = $2`, [ctx.orgId, id]);
        if (!agent) throw new AppError('not_found', 'Agent not found');
        const pointers = await tx<
          {
            live_version_id: string | null;
            pending_version_id: string | null;
            draft_version_id: string | null;
          }[]
        >`
        select live_version_id, pending_version_id, draft_version_id from callingagex.agents where id = ${id}`;
        const versions = await tx`
        select id, version_no, status, config, staff_note, submitted_at, applied_at, created_at
        from callingagex.agent_versions where agent_id = ${id} order by version_no desc`;
        // Test calls are visible to managers+ (RLS returns none for others).
        const testCalls = await tx`
        select id, to_number, recipient_name, status, error_code, call_status, duration_seconds,
               billed_minutes, summary, transcript, sent_at, completed_at, created_at
        from callingagex.test_calls where agent_id = ${id} and not is_staff_test
        order by created_at desc limit 20`;
        // Self-serve: publish and test calls run on our own voice engine (no setup queue).
        const voiceTests = services.telephony
          ? await withService(
              services.sql,
              (stx) => stx`
                select id, to_number, status, duration_seconds, created_at, outcome ->> 'result' as result
                from callingagex.voice_calls where agent_id = ${id} and purpose = 'test'
                order by created_at desc limit 10`,
            )
          : [];
        return {
          agent,
          ...pointers[0],
          versions,
          test_calls: testCalls,
          self_serve: Boolean(services.telephony),
          voice_tests: voiceTests,
        };
      },
    );
  });

  app.post<{ Params: { orgId: string } }>('/orgs/:orgId/agents', async (request, reply) => {
    const { config } = z
      .object({ config: agentDraftSchema })
      .strict()
      .parse(request.body ?? {});
    const agent = await orgWrite(
      services,
      request,
      request.params.orgId,
      'agents.manage',
      async (tx, ctx) => {
        await tx`select 1 from callingagex.organizations where id = ${ctx.orgId} for update`;
        const limit = await agentLimit(tx, ctx.orgId);
        const [count] = await tx<{ n: number }[]>`
        select count(*)::int as n from callingagex.agents where org_id = ${ctx.orgId} and archived_at is null`;
        if (limit !== null && count!.n >= limit) {
          throw new AppError(
            'conflict',
            `Your plan allows ${limit} agent${limit === 1 ? '' : 's'}. Buy a bigger plan or contact support.`,
          );
        }
        const [created] = await tx<{ id: string }[]>`
        insert into callingagex.agents (org_id, display_name, created_by)
        values (${ctx.orgId}, ${config.display_name}, ${ctx.auth.userId}) returning id`;
        const [version] = await tx<{ id: string }[]>`
        insert into callingagex.agent_versions (agent_id, org_id, version_no, config, config_schema_version, created_by)
        values (${created!.id}, ${ctx.orgId}, 1, ${tx.json(config as never)}, ${AGENT_CONFIG_SCHEMA_VERSION}, ${ctx.auth.userId})
        returning id`;
        await tx`update callingagex.agents set draft_version_id = ${version!.id} where id = ${created!.id}`;
        await writeAudit(tx, request, {
          actorType: 'customer',
          actorUserId: ctx.auth.userId,
          orgId: ctx.orgId,
          action: 'agent.created',
          targetType: 'agent',
          targetId: created!.id,
          after: { display_name: config.display_name, use_case: config.use_case },
        });
        return { id: created!.id, status: 'draft' };
      },
    );
    return reply.status(201).send({ agent });
  });

  /** Saves the editable draft (creating one from the latest version if needed). */
  app.patch<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/agents/:id/draft',
    async (request) => {
      const id = parseId(request.params.id, 'Agent');
      const { config } = z
        .object({ config: agentDraftSchema })
        .strict()
        .parse(request.body ?? {});
      return orgWrite(services, request, request.params.orgId, 'agents.manage', async (tx, ctx) => {
        const agent = await lockAgent(tx, ctx.orgId, id);
        let draftId = agent.draft_version_id;
        if (draftId) {
          await tx`update callingagex.agent_versions set config = ${tx.json(config as never)} where id = ${draftId}`;
        } else {
          const [v] = await tx<{ id: string }[]>`
          insert into callingagex.agent_versions (agent_id, org_id, version_no, config, config_schema_version, created_by)
          values (${id}, ${ctx.orgId}, ${await nextVersionNo(tx, id)}, ${tx.json(config as never)},
                  ${AGENT_CONFIG_SCHEMA_VERSION}, ${ctx.auth.userId})
          returning id`;
          draftId = v!.id;
          await tx`update callingagex.agents set draft_version_id = ${draftId} where id = ${id}`;
        }
        await tx`update callingagex.agents set display_name = ${config.display_name} where id = ${id}`;
        return { draft_version_id: draftId, status: await refreshStatus(tx, id) };
      });
    },
  );

  /** Sends the draft to the setup team. */
  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/agents/:id/submit',
    async (request) => {
      if (services.telephony) {
        throw new AppError(
          'conflict',
          'Agents go live when you publish them. Use Publish instead.',
        );
      }
      const id = parseId(request.params.id, 'Agent');
      return orgWrite(services, request, request.params.orgId, 'agents.manage', async (tx, ctx) => {
        const agent = await lockAgent(tx, ctx.orgId, id);
        if (!agent.draft_version_id)
          throw new AppError('conflict', 'There are no changes to submit.');
        const [draft] = await tx<{ id: string; config: unknown }[]>`
        select id, config from callingagex.agent_versions where id = ${agent.draft_version_id}`;
        const parsed = agentSubmitSchema.safeParse(draft!.config);
        if (!parsed.success) {
          throw new AppError(
            'validation_failed',
            'Complete the required fields before submitting.',
            parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          );
        }
        if (agent.pending_version_id) {
          const [pending] = await tx<{ status: string }[]>`
          select status from callingagex.agent_versions where id = ${agent.pending_version_id}`;
          if (pending && ['submitted', 'in_setup'].includes(pending.status)) {
            throw new AppError(
              'conflict',
              'An earlier version is still being set up. Wait for it to finish or withdraw it.',
            );
          }
          // Replaces a version that needed changes.
          await tx`update callingagex.agent_versions set status = 'superseded' where id = ${agent.pending_version_id}`;
          await tx`update callingagex.agent_setup_tasks set status = 'cancelled', closed_at = now()
                 where agent_version_id = ${agent.pending_version_id} and status in ('open', 'in_progress', 'waiting_customer')`;
        }
        await tx`update callingagex.agent_versions
               set status = 'submitted', submitted_by = ${ctx.auth.userId}, submitted_at = now(), staff_note = null
               where id = ${draft!.id}`;
        await tx`update callingagex.agents set pending_version_id = ${draft!.id}, draft_version_id = null where id = ${id}`;
        const [task] = await tx<{ id: string }[]>`
        insert into callingagex.agent_setup_tasks (agent_id, agent_version_id, org_id, kind, due_at)
        select ${id}, ${draft!.id}, ${ctx.orgId}, ${agent.live_version_id ? 'update' : 'new_agent'},
               now() + make_interval(hours => setup_sla_hours)
        from callingagex.platform_settings where id = 1
        returning id`;
        await writeAudit(tx, request, {
          actorType: 'customer',
          actorUserId: ctx.auth.userId,
          orgId: ctx.orgId,
          action: 'agent.submitted',
          targetType: 'agent',
          targetId: id,
          after: { version_id: draft!.id, task_id: task!.id },
        });
        return { status: await refreshStatus(tx, id) };
      });
    },
  );

  /** Takes a submitted version back before the setup team starts on it. */
  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/agents/:id/withdraw',
    async (request) => {
      const id = parseId(request.params.id, 'Agent');
      return orgWrite(services, request, request.params.orgId, 'agents.manage', async (tx, ctx) => {
        const agent = await lockAgent(tx, ctx.orgId, id);
        const [pending] = agent.pending_version_id
          ? await tx<
              { status: string }[]
            >`select status from callingagex.agent_versions where id = ${agent.pending_version_id}`
          : [];
        if (!pending || pending.status !== 'submitted') {
          throw new AppError(
            'conflict',
            'Only a submitted version that our team has not started can be withdrawn.',
          );
        }
        if (agent.draft_version_id) {
          await tx`update callingagex.agent_versions set status = 'superseded' where id = ${agent.draft_version_id}`;
        }
        await tx`update callingagex.agent_versions set status = 'draft', submitted_at = null where id = ${agent.pending_version_id}`;
        await tx`update callingagex.agents set draft_version_id = pending_version_id, pending_version_id = null where id = ${id}`;
        await tx`update callingagex.agent_setup_tasks set status = 'cancelled', closed_at = now()
               where agent_version_id = ${agent.pending_version_id} and status = 'open'`;
        return { status: await refreshStatus(tx, id) };
      });
    },
  );

  const setPaused =
    (paused: boolean) =>
    async (request: FastifyRequest<{ Params: { orgId: string; id: string } }>) => {
      const id = parseId(request.params.id, 'Agent');
      return orgWrite(services, request, request.params.orgId, 'agents.manage', async (tx, ctx) => {
        const agent = await lockAgent(tx, ctx.orgId, id);
        if (!agent.live_version_id)
          throw new AppError('conflict', 'Only live agents can be paused or resumed.');
        if (!paused && agent.paused_reason === 'platform') {
          throw new AppError(
            'conflict',
            'This agent was paused by our support team. Please contact support.',
          );
        }
        await tx`update callingagex.agents set paused_reason = ${paused ? 'customer' : null} where id = ${id}`;
        await writeAudit(tx, request, {
          actorType: 'customer',
          actorUserId: ctx.auth.userId,
          orgId: ctx.orgId,
          action: paused ? 'agent.paused' : 'agent.resumed',
          targetType: 'agent',
          targetId: id,
        });
        return { status: await refreshStatus(tx, id) };
      });
    };
  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/agents/:id/pause',
    setPaused(true),
  );
  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/agents/:id/resume',
    setPaused(false),
  );

  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/agents/:id/archive',
    async (request) => {
      const id = parseId(request.params.id, 'Agent');
      return orgWrite(
        services,
        request,
        request.params.orgId,
        'agents.archive',
        async (tx, ctx) => {
          await lockAgent(tx, ctx.orgId, id);
          const [busy] =
            await tx`select 1 from callingagex.test_calls where agent_id = ${id} and status in ('requested', 'sent')`;
          if (busy) throw new AppError('conflict', 'Wait for the running test call to finish.');
          await tx`update callingagex.agents set archived_at = now() where id = ${id}`;
          await tx`update callingagex.agent_setup_tasks set status = 'cancelled', closed_at = now()
               where agent_id = ${id} and status in ('open', 'in_progress', 'waiting_customer')`;
          await writeAudit(tx, request, {
            actorType: 'customer',
            actorUserId: ctx.auth.userId,
            orgId: ctx.orgId,
            action: 'agent.archived',
            targetType: 'agent',
            targetId: id,
          });
          return { status: await refreshStatus(tx, id) };
        },
      );
    },
  );

  // ------------------------------------------------------------------------------ test calls
  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/agents/:id/test-calls',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      if (services.telephony) {
        throw new AppError('conflict', 'Use "Call me" on the agent page to test it.');
      }
      const id = parseId(request.params.id, 'Agent');
      const body = z
        .object({
          to_number: z.string().min(5).max(20),
          recipient_name: z.string().trim().max(80).optional(),
        })
        .strict()
        .parse(request.body ?? {});
      const phone = normalizeIndianPhone(body.to_number);
      if (!phone.ok) {
        throw new AppError(
          'validation_failed',
          phone.reason === 'country_not_allowed'
            ? 'Only Indian numbers can be called for now.'
            : 'Enter a valid Indian phone number.',
        );
      }
      const result = await orgWrite(
        services,
        request,
        request.params.orgId,
        'agents.test_call',
        async (tx, ctx) => {
          const agent = await lockAgent(tx, ctx.orgId, id);
          if (!agent.live_version_id || agent.paused_reason) {
            throw new AppError(
              'conflict',
              'Test calls are available once the agent is live (and not paused).',
            );
          }
          const [link] = await tx<{ id: string; state: string | null }[]>`
          select id, state from callingagex.provider_agents where agent_id = ${id} and unlinked_at is null`;
          if (!link || link.state !== 'live') {
            throw new AppError(
              'service_unavailable',
              'This agent is not available for calls right now. Please try again later.',
            );
          }
          const [flags] = await tx<
            { dispatch_paused: boolean }[]
          >`select dispatch_paused from callingagex.platform_flags where id = 1`;
          if (flags?.dispatch_paused)
            throw new AppError(
              'service_unavailable',
              'Calling is temporarily unavailable. Please try again later.',
            );

          const [settings] = await tx<{ start: string; end: string; per_day: number }[]>`
          select to_char(s.calling_window_start, 'HH24:MI') as start, to_char(s.calling_window_end, 'HH24:MI') as end,
                 p.test_calls_per_day as per_day
          from callingagex.org_settings s cross join callingagex.platform_settings p
          where s.org_id = ${ctx.orgId} and p.id = 1`;
          if (!insideWindow(settings!.start, settings!.end)) {
            throw new AppError(
              'conflict',
              `Calls can only be placed between ${settings!.start} and ${settings!.end} (India time).`,
            );
          }
          const [usage] = await tx<{ today: number; same_number: number }[]>`
          select count(*)::int as today,
                 count(*) filter (where to_number = ${phone.e164})::int as same_number
          from callingagex.test_calls
          where org_id = ${ctx.orgId} and not is_staff_test and created_at > now() - interval '24 hours'`;
          if (usage!.today >= settings!.per_day)
            throw new AppError(
              'rate_limited',
              `You can place ${settings!.per_day} test calls per day.`,
            );
          if (usage!.same_number >= 3)
            throw new AppError('rate_limited', 'You can call the same number 3 times per day.');

          const testCallId = randomUUID();
          const [hold] = await tx<{ id: string }[]>`
          select callingagex.reserve_minutes(${ctx.orgId}, ${TEST_CALL_HOLD_MINUTES}, 'test_call', ${testCallId},
                                             ${`testcall:${testCallId}`}, interval '2 hours') as id`;
          const [row] = await tx`
          insert into callingagex.test_calls (id, org_id, agent_id, provider_agent_id, to_number, recipient_name, hold_id, requested_by)
          values (${testCallId}, ${ctx.orgId}, ${id}, ${link.id}, ${phone.e164}, ${body.recipient_name ?? null}, ${hold!.id}, ${ctx.auth.userId})
          returning id, to_number, recipient_name, status, created_at`;
          await writeAudit(tx, request, {
            actorType: 'customer',
            actorUserId: ctx.auth.userId,
            orgId: ctx.orgId,
            action: 'agent.test_call_requested',
            targetType: 'test_call',
            targetId: testCallId,
          });
          return row!;
        },
      );
      await services.jobs.send(JOBS.testCallSend, { testCallId: result.id });
      return reply.status(201).send({ test_call: result });
    },
  );
};
