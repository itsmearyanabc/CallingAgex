import { withService } from '@agex/db';
import {
  AppError,
  agentDraftSchema,
  agentSubmitSchema,
  JOBS,
  normalizeIndianPhone,
} from '@agex/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../auth/hooks';
import { writeAudit } from '../lib/audit';
import { parseId } from '../lib/request';
import type { Services } from '../services';
import { insideWindow, lockAgent, orgWrite, refreshStatus } from './agents';
import { inOrg } from './orgs';

/** Minutes reserved for a test call; the call is cut at the same length. */
export const VOICE_TEST_MINUTES = 3;

/**
 * Self-serve agents (when our own voice engine is running): customers publish their agent
 * themselves and test it by calling their own phone, with no setup queue.
 */
export const selfServeAgentRoutes: FastifyPluginAsync<{ services: Services }> = async (
  app,
  { services },
) => {
  const { sql } = services;
  app.addHook('preHandler', authenticate(services.verifyToken));

  const requireEngine = () => {
    if (!services.telephony) {
      throw new AppError(
        'service_unavailable',
        'This is not available yet. Submit the agent for setup instead.',
      );
    }
  };

  /** Puts the current draft live, after the same completeness checks as a submission. */
  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/agents/:id/publish',
    async (request) => {
      requireEngine();
      const id = parseId(request.params.id, 'Agent');
      return orgWrite(services, request, request.params.orgId, 'agents.manage', async (tx, ctx) => {
        const agent = await lockAgent(tx, ctx.orgId, id);
        if (!agent.draft_version_id)
          throw new AppError('conflict', 'There are no changes to publish.');
        const [draft] = await tx<{ id: string; config: unknown; version_no: number }[]>`
        select id, config, version_no from callingagex.agent_versions where id = ${agent.draft_version_id}`;
        const parsed = agentSubmitSchema.safeParse(draft!.config);
        if (!parsed.success) {
          throw new AppError(
            'validation_failed',
            'Complete the required fields before publishing.',
            parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          );
        }
        // Anything older that was waiting (from the staff-setup flow) is replaced.
        if (agent.pending_version_id) {
          await tx`update callingagex.agent_versions set status = 'superseded' where id = ${agent.pending_version_id}`;
          await tx`update callingagex.agent_setup_tasks set status = 'cancelled', closed_at = now()
                 where agent_version_id = ${agent.pending_version_id} and status in ('open', 'in_progress', 'waiting_customer')`;
        }
        if (agent.live_version_id) {
          await tx`update callingagex.agent_versions set status = 'superseded' where id = ${agent.live_version_id}`;
        }
        await tx`update callingagex.agent_versions
               set status = 'live', submitted_by = ${ctx.auth.userId}, submitted_at = now(),
                   applied_by = ${ctx.auth.userId}, applied_at = now(), staff_note = null
               where id = ${draft!.id}`;
        await tx`update callingagex.agents
               set live_version_id = ${draft!.id}, draft_version_id = null, pending_version_id = null
               where id = ${id}`;
        await writeAudit(tx, request, {
          actorType: 'customer',
          actorUserId: ctx.auth.userId,
          orgId: ctx.orgId,
          action: 'agent.published',
          targetType: 'agent',
          targetId: id,
          after: { version_id: draft!.id, version_no: draft!.version_no },
        });
        return { status: await refreshStatus(tx, id), version_no: draft!.version_no };
      });
    },
  );

  /** Calls the customer's own phone with the draft (or live) version, so they can hear it. */
  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/agents/:id/voice-test',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      requireEngine();
      const id = parseId(request.params.id, 'Agent');
      const body = z
        .object({
          to_number: z.string().min(5).max(20),
          name: z.string().trim().max(80).optional(),
          version: z.enum(['draft', 'live']).default('draft'),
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
      const call = await orgWrite(
        services,
        request,
        request.params.orgId,
        'agents.test_call',
        async (tx, ctx) => {
          const agent = await lockAgent(tx, ctx.orgId, id);
          const versionId =
            body.version === 'live'
              ? agent.live_version_id
              : (agent.draft_version_id ?? agent.live_version_id);
          if (!versionId) throw new AppError('conflict', 'Save the agent first.');
          const [version] = await tx<
            { config: unknown }[]
          >`select config from callingagex.agent_versions where id = ${versionId}`;
          const cfg = agentDraftSchema.safeParse(version!.config);
          if (!cfg.success || !cfg.data.greeting?.trim()) {
            throw new AppError('validation_failed', 'Add at least a greeting before a test call.');
          }
          const [flags] = await tx<{ dispatch_paused: boolean }[]>`
          select dispatch_paused from callingagex.platform_flags where id = 1`;
          if (flags?.dispatch_paused) {
            throw new AppError(
              'service_unavailable',
              'Calling is temporarily unavailable. Please try again later.',
            );
          }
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
          const [usage] = await tx<{ today: number; same_number: number; live: number }[]>`
          select count(*)::int as today,
                 count(*) filter (where to_number = ${phone.e164})::int as same_number,
                 count(*) filter (where ended_at is null)::int as live
          from callingagex.voice_calls
          where org_id = ${ctx.orgId} and purpose = 'test' and created_at > now() - interval '24 hours'`;
          if (usage!.live > 0)
            throw new AppError('conflict', 'A test call is already in progress.');
          if (usage!.today >= settings!.per_day) {
            throw new AppError(
              'rate_limited',
              `You can place ${settings!.per_day} test calls per day.`,
            );
          }
          if (usage!.same_number >= 3)
            throw new AppError('rate_limited', 'You can call the same number 3 times per day.');
          const [dnc] = await tx`
          select 1 from callingagex.suppression_entries
          where phone_e164 = ${phone.e164} and (org_id = ${ctx.orgId} or org_id is null)`;
          if (dnc) throw new AppError('conflict', 'This number is on the do-not-call list.');

          const [vc] = await tx<{ id: string }[]>`
          insert into callingagex.voice_calls (org_id, agent_id, agent_version_id, purpose, to_number, from_number,
            status, created_by, contact_vars)
          values (${ctx.orgId}, ${id}, ${versionId}, 'test', ${phone.e164}, '', 'queued', ${ctx.auth.userId},
                  ${tx.json(body.name ? { name: body.name, first_name: body.name.split(/\s+/)[0]! } : {})})
          returning id`;
          // Test calls use real minutes, reserved before the phone rings (prepaid).
          const [hold] = await tx<{ id: string }[]>`
          select callingagex.reserve_minutes(${ctx.orgId}, ${VOICE_TEST_MINUTES}, 'voice_call', ${vc!.id},
                                             ${`hold:vc:${vc!.id}`}, interval '1 hour') as id`;
          await tx`update callingagex.voice_calls set hold_id = ${hold!.id} where id = ${vc!.id}`;
          await writeAudit(tx, request, {
            actorType: 'customer',
            actorUserId: ctx.auth.userId,
            orgId: ctx.orgId,
            action: 'agent.test_call_requested',
            targetType: 'voice_call',
            targetId: vc!.id,
            after: { version: body.version },
          });
          return vc!;
        },
      );
      await services.jobs.send(JOBS.voiceTestCall, { voiceCallId: call.id });
      return reply.status(201).send({ voice_call_id: call.id });
    },
  );

  /** A test call's progress: status, live transcript, answers and outcome (polled by the page). */
  app.get<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/voice-calls/:id',
    async (request) => {
      const id = parseId(request.params.id, 'Call');
      const ctx = await inOrg(
        services,
        request,
        request.params.orgId,
        { permission: 'agents.test_call' },
        async (_tx, c) => c,
      );
      const [row] = await withService(
        sql,
        (tx) => tx`
        select id, purpose, to_number, status, answered_at, ended_at, duration_seconds, transcript, outcome, summary,
               (cost_breakdown ->> 'billed_minutes')::int as billed_minutes, created_at
        from callingagex.voice_calls where id = ${id} and org_id = ${ctx.orgId}`,
      );
      if (!row) throw new AppError('not_found', 'Call not found');
      return { call: row };
    },
  );
};
