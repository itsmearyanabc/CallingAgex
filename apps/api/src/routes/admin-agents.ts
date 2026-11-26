import { randomUUID } from 'node:crypto';
import { notify, withService } from '@agex/db';
import {
  AppError,
  configDiff,
  JOBS,
  normalizeIndianPhone,
  type AgentConfig,
  type StaffPermission,
  type StaffRole,
} from '@agex/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AuthClaims } from '../auth/verify';
import { writeAudit } from '../lib/audit';
import { parseId } from '../lib/request';
import type { Services } from '../services';
import { refreshStatus } from './agents';

type StaffOf = (
  request: FastifyRequest,
  permission?: StaffPermission,
) => { auth: AuthClaims; role: StaffRole };

/** What staff must tick before an agent goes live (design §4.3). */
export const SETUP_CHECKLIST = [
  'studio_created',
  'language_voice_match',
  'disclosure_included',
  'opt_out_included',
  'script_reviewed',
  'staff_test_call_ok',
] as const;

interface TaskRow {
  id: string;
  agent_id: string;
  agent_version_id: string;
  org_id: string;
  kind: 'new_agent' | 'update';
  status: string;
  checklist: Record<string, boolean>;
}

export function registerAdminAgents(app: FastifyInstance, services: Services, staffOf: StaffOf) {
  const { sql } = services;

  const lockTask = async (tx: Parameters<Parameters<typeof withService>[1]>[0], taskId: string) => {
    const [task] = await tx<TaskRow[]>`
      select id, agent_id, agent_version_id, org_id, kind, status, checklist
      from callingagex.agent_setup_tasks where id = ${taskId} for update`;
    if (!task) throw new AppError('not_found', 'Setup task not found');
    return task;
  };

  const requireActive = (task: TaskRow) => {
    if (!['open', 'in_progress', 'waiting_customer'].includes(task.status)) {
      throw new AppError('conflict', 'This setup task is already closed.');
    }
  };

  app.get<{ Querystring: { status?: string } }>('/admin/agent-setup', async (request) => {
    staffOf(request);
    const closed = request.query.status === 'closed';
    const tasks = await withService(
      sql,
      (tx) => tx`
      select t.id, t.kind, t.status, t.due_at, t.created_at, t.closed_at, t.due_at < now() as overdue,
             a.display_name as agent_name, a.id as agent_id, o.name as org_name, o.id as org_id,
             v.version_no, v.config->>'language' as language, v.config->>'use_case' as use_case,
             p.email as assignee_email
      from callingagex.agent_setup_tasks t
      join callingagex.agents a on a.id = t.agent_id
      join callingagex.organizations o on o.id = t.org_id
      join callingagex.agent_versions v on v.id = t.agent_version_id
      left join callingagex.profiles p on p.id = t.assignee
      where ${closed ? sql`t.status in ('done', 'cancelled')` : sql`t.status in ('open', 'in_progress', 'waiting_customer')`}
      order by ${closed ? sql`t.closed_at desc` : sql`t.due_at asc`}
      limit 200`,
    );
    return { tasks };
  });

  app.get<{ Params: { taskId: string } }>('/admin/agent-setup/:taskId', async (request) => {
    staffOf(request);
    const taskId = parseId(request.params.taskId, 'Setup task');
    return withService(sql, async (tx) => {
      const [task] = await tx`
        select t.*, p.email as assignee_email from callingagex.agent_setup_tasks t
        left join callingagex.profiles p on p.id = t.assignee where t.id = ${taskId}`;
      if (!task) throw new AppError('not_found', 'Setup task not found');
      const [agent] = await tx`select * from callingagex.agents where id = ${task.agent_id}`;
      const [version] = await tx<
        { config: AgentConfig; version_no: number; status: string; staff_note: string | null }[]
      >`
        select id, version_no, status, config, staff_note, submitted_at from callingagex.agent_versions
        where id = ${task.agent_version_id}`;
      const [live] = agent!.live_version_id
        ? await tx<{ config: AgentConfig; version_no: number }[]>`
            select version_no, config from callingagex.agent_versions where id = ${agent!.live_version_id}`
        : [];
      const [org] =
        await tx`select id, name, slug, status, industry from callingagex.organizations where id = ${task.org_id}`;
      const [link] = await tx`
        select id, external_agent_id, name, state, language, gender, phone_number, verified_at,
               last_synced_at, missing_since
        from callingagex.provider_agents where agent_id = ${task.agent_id} and unlinked_at is null`;
      const testCalls = await tx`
        select id, to_number, status, error_code, call_status, duration_seconds, summary, transcript, is_staff_test, created_at
        from callingagex.test_calls where agent_id = ${task.agent_id} order by created_at desc limit 10`;
      return {
        task,
        agent,
        version,
        live_version: live ?? null,
        changes: live ? configDiff(live.config, version!.config) : null,
        organization: org,
        link: link ?? null,
        test_calls: testCalls,
        checklist_items: SETUP_CHECKLIST,
      };
    });
  });

  app.post<{ Params: { taskId: string } }>('/admin/agent-setup/:taskId/claim', async (request) => {
    const staff = staffOf(request, 'agents.setup');
    const taskId = parseId(request.params.taskId, 'Setup task');
    return withService(sql, async (tx) => {
      const task = await lockTask(tx, taskId);
      requireActive(task);
      await tx`update callingagex.agent_setup_tasks set status = 'in_progress', assignee = ${staff.auth.userId} where id = ${taskId}`;
      await tx`update callingagex.agent_versions set status = 'in_setup' where id = ${task.agent_version_id} and status in ('submitted', 'changes_requested')`;
      await refreshStatus(tx, task.agent_id);
      return { status: 'in_progress' };
    });
  });

  app.patch<{ Params: { taskId: string } }>('/admin/agent-setup/:taskId', async (request) => {
    staffOf(request, 'agents.setup');
    const taskId = parseId(request.params.taskId, 'Setup task');
    const body = z
      .object({
        checklist: z.record(z.enum(SETUP_CHECKLIST), z.boolean()).optional(),
        internal_notes: z.string().max(5000).nullable().optional(),
      })
      .strict()
      .parse(request.body ?? {});
    return withService(sql, async (tx) => {
      const task = await lockTask(tx, taskId);
      requireActive(task);
      const checklist = { ...task.checklist, ...(body.checklist ?? {}) };
      const [row] = await tx`
        update callingagex.agent_setup_tasks
           set checklist = ${tx.json(checklist)},
               internal_notes = ${body.internal_notes === undefined ? sql`internal_notes` : body.internal_notes}
         where id = ${taskId}
        returning checklist, internal_notes`;
      return { task: row };
    });
  });

  app.post<{ Params: { taskId: string } }>(
    '/admin/agent-setup/:taskId/request-changes',
    async (request) => {
      const staff = staffOf(request, 'agents.setup');
      const taskId = parseId(request.params.taskId, 'Setup task');
      const { note } = z
        .object({ note: z.string().trim().min(5).max(2000) })
        .strict()
        .parse(request.body ?? {});
      return withService(sql, async (tx) => {
        const task = await lockTask(tx, taskId);
        requireActive(task);
        await tx`update callingagex.agent_versions set status = 'changes_requested', staff_note = ${note} where id = ${task.agent_version_id}`;
        await tx`update callingagex.agent_setup_tasks set status = 'waiting_customer' where id = ${taskId}`;
        const [agentRow] = await tx<
          { display_name: string }[]
        >`select display_name from callingagex.agents where id = ${task.agent_id}`;
        await notify(tx, {
          orgId: task.org_id,
          minRole: 'manager',
          type: 'agent.changes_requested',
          title: `${agentRow?.display_name ?? 'Your agent'} needs a few changes`,
          body: note,
          link: `/app/agents/${task.agent_id}`,
          severity: 'warning',
        });
        await writeAudit(tx, request, {
          actorType: 'staff',
          actorUserId: staff.auth.userId,
          orgId: task.org_id,
          action: 'admin.agent_changes_requested',
          targetType: 'agent',
          targetId: task.agent_id,
          reason: note,
        });
        return { status: await refreshStatus(tx, task.agent_id) };
      });
    },
  );

  /** Links the agent built in the provider's studio. The worker then verifies it exists. */
  app.post<{ Params: { taskId: string } }>('/admin/agent-setup/:taskId/link', async (request) => {
    const staff = staffOf(request, 'agents.link');
    const taskId = parseId(request.params.taskId, 'Setup task');
    const { external_agent_id } = z
      .object({ external_agent_id: z.string().trim().min(1).max(200) })
      .strict()
      .parse(request.body ?? {});
    const link = await withService(sql, async (tx) => {
      const task = await lockTask(tx, taskId);
      requireActive(task);
      const [current] = await tx<{ id: string; external_agent_id: string }[]>`
        select id, external_agent_id from callingagex.provider_agents where agent_id = ${task.agent_id} and unlinked_at is null`;
      if (current) {
        if (current.external_agent_id === external_agent_id) return current;
        throw new AppError(
          'conflict',
          'This agent is already linked. Updates keep the same voice agent; unlink first if it really must change.',
        );
      }
      const [account] = await tx<
        { id: string }[]
      >`select id from callingagex.provider_accounts where provider_code = 'humanawaaz' order by is_default desc limit 1`;
      const [existing] = await tx<
        { id: string; agent_id: string | null; unlinked_at: Date | null; org_id: string | null }[]
      >`
        select id, agent_id, unlinked_at, org_id from callingagex.provider_agents
        where provider_account_id = ${account!.id} and external_agent_id = ${external_agent_id} for update`;
      let id: string;
      if (existing) {
        if (existing.agent_id && !existing.unlinked_at) {
          throw new AppError(
            'conflict',
            'That voice agent is already linked to another Calling Agex agent.',
          );
        }
        if (existing.org_id && existing.org_id !== task.org_id) {
          throw new AppError(
            'conflict',
            'That voice agent belonged to another organization and cannot be reused.',
          );
        }
        await tx`update callingagex.provider_agents
                 set org_id = ${task.org_id}, agent_id = ${task.agent_id}, linked_by = ${staff.auth.userId},
                     linked_at = now(), unlinked_at = null, unlinked_by = null, verified_at = null
                 where id = ${existing.id}`;
        id = existing.id;
      } else {
        const [row] = await tx<{ id: string }[]>`
          insert into callingagex.provider_agents (provider_account_id, external_agent_id, org_id, agent_id, linked_by, linked_at)
          values (${account!.id}, ${external_agent_id}, ${task.org_id}, ${task.agent_id}, ${staff.auth.userId}, now())
          returning id`;
        id = row!.id;
      }
      await writeAudit(tx, request, {
        actorType: 'staff',
        actorUserId: staff.auth.userId,
        orgId: task.org_id,
        action: 'admin.agent_linked',
        targetType: 'agent',
        targetId: task.agent_id,
        after: { external_agent_id },
      });
      return { id, external_agent_id };
    });
    await services.jobs.send(JOBS.agentsVerifyLink, { providerAgentId: link.id });
    return { link: { ...link, verification: 'pending' } };
  });

  app.post<{ Params: { taskId: string } }>(
    '/admin/agent-setup/:taskId/complete',
    async (request) => {
      const staff = staffOf(request, 'agents.link');
      const taskId = parseId(request.params.taskId, 'Setup task');
      return withService(sql, async (tx) => {
        const task = await lockTask(tx, taskId);
        requireActive(task);
        const missing = SETUP_CHECKLIST.filter((item) => !task.checklist[item]);
        if (missing.length) {
          throw new AppError(
            'validation_failed',
            `Tick every checklist item first (${missing.join(', ')}).`,
          );
        }
        const [link] = await tx<
          { verified_at: Date | null; state: string | null; missing_since: Date | null }[]
        >`
        select verified_at, state, missing_since from callingagex.provider_agents
        where agent_id = ${task.agent_id} and unlinked_at is null`;
        if (!link || !link.verified_at || link.missing_since) {
          throw new AppError('conflict', 'Link the voice agent and wait for it to be verified.');
        }
        if (link.state !== 'live') {
          throw new AppError(
            'conflict',
            'The voice agent is not live in the studio yet. Publish it, then try again.',
          );
        }
        const [agent] = await tx<{ live_version_id: string | null }[]>`
        select live_version_id from callingagex.agents where id = ${task.agent_id} for update`;
        if (agent!.live_version_id) {
          await tx`update callingagex.agent_versions set status = 'superseded' where id = ${agent!.live_version_id}`;
        }
        await tx`update callingagex.agent_versions
               set status = 'live', applied_by = ${staff.auth.userId}, applied_at = now()
               where id = ${task.agent_version_id}`;
        await tx`update callingagex.agents
               set live_version_id = ${task.agent_version_id}, pending_version_id = null,
                   paused_reason = case when paused_reason = 'platform' then null else paused_reason end
               where id = ${task.agent_id}`;
        await tx`update callingagex.agent_setup_tasks set status = 'done', closed_at = now() where id = ${taskId}`;
        const [agentRow] = await tx<
          { display_name: string }[]
        >`select display_name from callingagex.agents where id = ${task.agent_id}`;
        await notify(tx, {
          orgId: task.org_id,
          minRole: 'member',
          type: task.kind === 'update' ? 'agent.updated' : 'agent.live',
          title:
            task.kind === 'update'
              ? `Your changes to ${agentRow?.display_name} are live`
              : `${agentRow?.display_name} is live`,
          body:
            task.kind === 'update'
              ? undefined
              : 'Place a test call to hear it, then launch a campaign.',
          link: `/app/agents/${task.agent_id}`,
          severity: 'success',
        });
        await writeAudit(tx, request, {
          actorType: 'staff',
          actorUserId: staff.auth.userId,
          orgId: task.org_id,
          action: task.kind === 'update' ? 'admin.agent_update_applied' : 'admin.agent_went_live',
          targetType: 'agent',
          targetId: task.agent_id,
        });
        return { status: await refreshStatus(tx, task.agent_id) };
      });
    },
  );

  // ------------------------------------------------------------------------------ provider agents
  app.get('/admin/provider-agents', async (request) => {
    staffOf(request);
    const agents = await withService(
      sql,
      (tx) => tx`
      select pa.id, pa.external_agent_id, pa.name, pa.state, pa.language, pa.gender, pa.phone_number,
             pa.verified_at, pa.last_synced_at, pa.missing_since, pa.linked_at, pa.unlinked_at,
             a.display_name as agent_name, a.id as agent_id, o.name as org_name, o.id as org_id
      from callingagex.provider_agents pa
      left join callingagex.agents a on a.id = pa.agent_id
      left join callingagex.organizations o on o.id = pa.org_id
      order by (pa.agent_id is null) desc, o.name nulls first, pa.name`,
    );
    return { agents };
  });

  app.post('/admin/provider-agents/sync', async (request) => {
    staffOf(request, 'agents.setup');
    await services.jobs.send(JOBS.agentsSync, {}, { singletonKey: 'manual-sync' });
    return { queued: true };
  });

  app.post<{ Params: { id: string } }>('/admin/provider-agents/:id/unlink', async (request) => {
    const staff = staffOf(request, 'settings.manage');
    const id = parseId(request.params.id, 'Voice agent');
    const { reason } = z
      .object({ reason: z.string().trim().min(5).max(500) })
      .strict()
      .parse(request.body ?? {});
    return withService(sql, async (tx) => {
      const [row] = await tx<{ agent_id: string | null; org_id: string | null }[]>`
        update callingagex.provider_agents set unlinked_at = now(), unlinked_by = ${staff.auth.userId}
        where id = ${id} and agent_id is not null and unlinked_at is null
        returning agent_id, org_id`;
      if (!row) throw new AppError('not_found', 'Linked voice agent not found');
      await writeAudit(tx, request, {
        actorType: 'staff',
        actorUserId: staff.auth.userId,
        orgId: row.org_id,
        action: 'admin.agent_unlinked',
        targetType: 'agent',
        targetId: row.agent_id ?? undefined,
        reason,
      });
      return { unlinked: true };
    });
  });

  /** Free staff test call (e.g. during setup, before the agent is live for the customer). */
  app.post<{ Params: { agentId: string } }>(
    '/admin/agents/:agentId/test-calls',
    async (request, reply) => {
      const staff = staffOf(request, 'agents.setup');
      const agentId = parseId(request.params.agentId, 'Agent');
      const { to_number } = z
        .object({ to_number: z.string().min(5).max(20) })
        .strict()
        .parse(request.body ?? {});
      const phone = normalizeIndianPhone(to_number);
      if (!phone.ok) throw new AppError('validation_failed', 'Enter a valid Indian phone number.');
      const testCall = await withService(sql, async (tx) => {
        const [link] = await tx<
          { id: string; org_id: string; state: string | null; verified_at: Date | null }[]
        >`
        select id, org_id, state, verified_at from callingagex.provider_agents
        where agent_id = ${agentId} and unlinked_at is null`;
        if (!link?.verified_at)
          throw new AppError('conflict', 'Link and verify the voice agent first.');
        if (link.state !== 'live')
          throw new AppError('conflict', 'Publish the voice agent in the studio first.');
        const id = randomUUID();
        const [row] = await tx`
        insert into callingagex.test_calls (id, org_id, agent_id, provider_agent_id, to_number, requested_by, is_staff_test)
        values (${id}, ${link.org_id}, ${agentId}, ${link.id}, ${phone.e164}, ${staff.auth.userId}, true)
        returning id, to_number, status, created_at`;
        await writeAudit(tx, request, {
          actorType: 'staff',
          actorUserId: staff.auth.userId,
          orgId: link.org_id,
          action: 'admin.agent_test_call',
          targetType: 'test_call',
          targetId: id,
        });
        return row!;
      });
      await services.jobs.send(JOBS.testCallSend, { testCallId: testCall.id });
      return reply.status(201).send({ test_call: testCall });
    },
  );

  app.get('/admin/platform-flags', async (request) => {
    staffOf(request);
    const [flags] = await withService(
      sql,
      (tx) => tx`select * from callingagex.platform_flags where id = 1`,
    );
    return { flags };
  });

  app.post('/admin/platform-flags/dispatch', async (request) => {
    const staff = staffOf(request, 'orgs.suspend');
    const body = z
      .object({ paused: z.boolean(), reason: z.string().trim().min(5).max(300) })
      .strict()
      .parse(request.body ?? {});
    return withService(sql, async (tx) => {
      const [flags] = await tx`
        update callingagex.platform_flags
           set dispatch_paused = ${body.paused},
               dispatch_paused_reason = ${body.paused ? body.reason : null},
               dispatch_paused_at = ${body.paused ? sql`now()` : null},
               dispatch_paused_by = ${body.paused ? staff.auth.userId : null}
         where id = 1 returning *`;
      await writeAudit(tx, request, {
        actorType: 'staff',
        actorUserId: staff.auth.userId,
        action: body.paused ? 'admin.calling_paused' : 'admin.calling_resumed',
        targetType: 'platform_flags',
        targetId: '1',
        reason: body.reason,
      });
      return { flags };
    });
  });
}
