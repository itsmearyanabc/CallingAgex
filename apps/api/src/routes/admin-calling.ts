import { notify, withService } from '@agex/db';
import { AppError, normalizeIndianPhone, type StaffPermission, type StaffRole } from '@agex/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AuthClaims } from '../auth/verify';
import { writeAudit } from '../lib/audit';
import { parseId } from '../lib/request';
import type { Services } from '../services';

type StaffOf = (
  request: FastifyRequest,
  permission?: StaffPermission,
) => { auth: AuthClaims; role: StaffRole };

const reasonSchema = z.object({ reason: z.string().trim().min(5).max(500) }).strict();

export function registerAdminCalling(app: FastifyInstance, services: Services, staffOf: StaffOf) {
  const { sql } = services;

  app.get<{ Querystring: { status?: string } }>('/admin/campaigns', async (request) => {
    staffOf(request);
    const active = request.query.status !== 'all';
    const campaigns = await withService(
      sql,
      (tx) => tx`
      select k.id, k.name, k.status, k.blocked_reason, k.purpose, k.started_at, k.created_at,
             o.name as org_name, o.id as org_id, a.display_name as agent_name,
             (select count(*)::int from callingagex.campaign_recipients r where r.campaign_id = k.id) as recipients,
             (select count(*)::int from callingagex.campaign_recipients r
               where r.campaign_id = k.id and r.status in ('pending', 'queued', 'dispatched')) as remaining,
             (select coalesce(sum(billed_minutes), 0)::int from callingagex.calls c where c.campaign_id = k.id) as minutes_used
      from callingagex.campaigns k
      join callingagex.organizations o on o.id = k.org_id
      join callingagex.agents a on a.id = k.agent_id
      where ${active ? sql`k.status in ('running', 'scheduled', 'paused')` : sql`true`}
      order by k.created_at desc limit 200`,
    );
    return { campaigns };
  });

  app.post<{ Params: { id: string } }>('/admin/campaigns/:id/stop', async (request) => {
    const staff = staffOf(request, 'orgs.suspend');
    const id = parseId(request.params.id, 'Campaign');
    const { reason } = reasonSchema.parse(request.body ?? {});
    return withService(sql, async (tx) => {
      const [c] = await tx<{ org_id: string; status: string }[]>`
        select org_id, status from callingagex.campaigns where id = ${id} for update`;
      if (!c) throw new AppError('not_found', 'Campaign not found');
      if (!['running', 'scheduled', 'paused'].includes(c.status))
        throw new AppError('conflict', 'This campaign is not active.');
      await tx`update callingagex.campaigns set status = 'stopped', stopped_by = ${staff.auth.userId},
               stop_reason = ${`Stopped by support: ${reason}`}, completed_at = now() where id = ${id}`;
      await tx`update callingagex.campaign_recipients set status = 'canceled', updated_at = now()
               where campaign_id = ${id} and status = 'pending'`;
      await tx`update callingagex.dispatch_chunks set stop_requested = true
               where campaign_id = ${id} and status in ('prepared', 'sending', 'sent')`;
      await notify(tx, {
        orgId: c.org_id,
        minRole: 'member',
        type: 'campaign.stopped_by_staff',
        title: 'A campaign was stopped by our support team',
        body: reason,
        link: `/app/campaigns/${id}`,
        severity: 'critical',
      });
      await writeAudit(tx, request, {
        actorType: 'staff',
        actorUserId: staff.auth.userId,
        orgId: c.org_id,
        action: 'admin.campaign_stopped',
        targetType: 'campaign',
        targetId: id,
        reason,
      });
      return { status: 'stopped' };
    });
  });

  // ------------------------------------------------------------------------------ calls & billing review
  app.get<{ Querystring: { billing_state?: string; org_id?: string } }>(
    '/admin/calls',
    async (request) => {
      staffOf(request);
      const state = z
        .enum(['review', 'pending', 'settled', 'not_billable', 'internal'])
        .optional()
        .parse(request.query.billing_state || undefined);
      const orgId = request.query.org_id ? parseId(request.query.org_id, 'Organization') : null;
      const calls = await withService(
        sql,
        (tx) => tx`
      select c.id, c.org_id, o.name as org_name, c.origin, c.to_number, c.status, c.duration_seconds,
             c.billed_minutes, c.billing_state, c.billing_note, c.provider_created_at, c.summary,
             k.name as campaign_name, a.display_name as agent_name
      from callingagex.calls c
      join callingagex.organizations o on o.id = c.org_id
      left join callingagex.campaigns k on k.id = c.campaign_id
      left join callingagex.agents a on a.id = c.agent_id
      where true
        ${state ? tx`and c.billing_state = ${state}` : tx``}
        ${orgId ? tx`and c.org_id = ${orgId}` : tx``}
      order by c.provider_created_at desc limit 200`,
      );
      return { calls };
    },
  );

  /** Decide on a call the engine couldn't bill automatically (e.g. a call started outside Calling Agex). */
  app.post<{ Params: { id: string } }>('/admin/calls/:id/resolve', async (request) => {
    const staff = staffOf(request, 'purchases.confirm');
    const id = parseId(request.params.id, 'Call');
    const body = z
      .object({
        action: z.enum(['charge', 'no_charge', 'internal']),
        minutes: z.number().int().min(0).max(600).optional(),
        reason: z.string().trim().min(5).max(500),
      })
      .strict()
      .parse(request.body ?? {});
    return withService(sql, async (tx) => {
      const [call] = await tx<
        { org_id: string; billing_state: string; duration_seconds: number | null; status: string }[]
      >`
        select org_id, billing_state, duration_seconds, status from callingagex.calls where id = ${id} for update`;
      if (!call) throw new AppError('not_found', 'Call not found');
      if (call.billing_state !== 'review')
        throw new AppError('conflict', 'This call is not waiting for review.');
      if (body.action === 'charge') {
        const minutes =
          body.minutes ?? (call.duration_seconds ? Math.ceil(call.duration_seconds / 60) : 0);
        const [account] = await tx<{ cost: number }[]>`
          select cost_per_minute_paise as cost from callingagex.provider_accounts where is_default`;
        await tx`select callingagex.settle_usage(${call.org_id}, null, ${id}, ${minutes}, ${account!.cost}, ${`usage:${id}`})`;
        await tx`update callingagex.calls set billing_state = 'settled', billed_minutes = ${minutes}, billing_note = ${body.reason} where id = ${id}`;
      } else {
        await tx`update callingagex.calls set billing_state = ${body.action === 'internal' ? 'internal' : 'not_billable'},
                 billing_note = ${body.reason} where id = ${id}`;
      }
      await writeAudit(tx, request, {
        actorType: 'staff',
        actorUserId: staff.auth.userId,
        orgId: call.org_id,
        action: 'admin.call_billing_resolved',
        targetType: 'call',
        targetId: id,
        reason: body.reason,
        after: { action: body.action, minutes: body.minutes ?? null },
      });
      return { resolved: true };
    });
  });

  // ------------------------------------------------------------------------------ system
  app.get('/admin/system', async (request) => {
    staffOf(request);
    return withService(sql, async (tx) => {
      const lanes = await tx`
        select l.provider_agent_id, l.next_action_at, l.consecutive_errors, l.updated_at,
               pa.external_agent_id, pa.state, a.display_name as agent_name, o.name as org_name,
               ch.id as chunk_id, ch.status as chunk_status, ch.numbers_count, ch.provider_state,
               ch.provider_dispatched, ch.sent_at, ch.short_done, k.name as campaign_name
        from callingagex.agent_lanes l
        join callingagex.provider_agents pa on pa.id = l.provider_agent_id
        left join callingagex.agents a on a.id = pa.agent_id
        join callingagex.organizations o on o.id = l.org_id
        left join callingagex.dispatch_chunks ch on ch.id = l.active_chunk_id
        left join callingagex.campaigns k on k.id = ch.campaign_id
        order by l.updated_at desc`;
      const [flags] = await tx`select * from callingagex.platform_flags where id = 1`;
      const [worker] =
        await tx`select worker_id, last_beat_at, version from callingagex.worker_heartbeats order by last_beat_at desc limit 1`;
      const [errors] = await tx<{ total: number; failed: number }[]>`
        select count(*)::int as total, count(*) filter (where error_code is not null)::int as failed
        from callingagex.provider_api_log where created_at > now() - interval '15 minutes'`;
      const [review] = await tx<
        { n: number }[]
      >`select count(*)::int as n from callingagex.calls where billing_state = 'review'`;
      return {
        lanes,
        flags,
        worker: worker ?? null,
        provider_requests_15m: errors,
        calls_in_review: review!.n,
      };
    });
  });

  app.post<{ Params: { id: string } }>('/admin/orgs/:id/promotional', async (request) => {
    const staff = staffOf(request, 'orgs.suspend');
    const id = parseId(request.params.id, 'Organization');
    const body = z
      .object({ allowed: z.boolean(), reason: z.string().trim().min(5).max(500) })
      .strict()
      .parse(request.body ?? {});
    return withService(sql, async (tx) => {
      const [row] =
        await tx`update callingagex.organizations set promotional_allowed = ${body.allowed} where id = ${id} returning id`;
      if (!row) throw new AppError('not_found', 'Organization not found');
      await writeAudit(tx, request, {
        actorType: 'staff',
        actorUserId: staff.auth.userId,
        orgId: id,
        action: body.allowed ? 'admin.promotional_enabled' : 'admin.promotional_disabled',
        targetType: 'organization',
        targetId: id,
        reason: body.reason,
      });
      return { promotional_allowed: body.allowed };
    });
  });

  // ------------------------------------------------------------------------------ platform do-not-call list
  app.get('/admin/suppression', async (request) => {
    staffOf(request);
    const entries = await withService(
      sql,
      (tx) => tx`
      select id, phone_e164, reason, source, note, created_at from callingagex.suppression_entries
      where org_id is null order by created_at desc limit 500`,
    );
    return { entries };
  });

  app.post('/admin/suppression', async (request, reply) => {
    const staff = staffOf(request, 'orgs.suspend');
    const body = z
      .object({
        phone: z.string().min(5).max(30),
        reason: z.enum(['complaint', 'legal', 'manual', 'dnd_request']),
        note: z.string().trim().max(500).optional(),
      })
      .strict()
      .parse(request.body ?? {});
    const phone = normalizeIndianPhone(body.phone);
    if (!phone.ok) throw new AppError('validation_failed', 'Enter a valid Indian phone number.');
    await withService(sql, async (tx) => {
      await tx`insert into callingagex.suppression_entries (org_id, phone_e164, reason, source, note, created_by)
               values (null, ${phone.e164}, ${body.reason}, 'staff', ${body.note ?? null}, ${staff.auth.userId})
               on conflict do nothing`;
      await writeAudit(tx, request, {
        actorType: 'staff',
        actorUserId: staff.auth.userId,
        action: 'admin.platform_suppression_added',
        targetType: 'suppression',
        targetId: phone.e164.slice(-4),
        reason: body.note ?? body.reason,
      });
    });
    return reply.status(201).send({ added: true });
  });
}

export function registerAdminSupport(app: FastifyInstance, services: Services, staffOf: StaffOf) {
  const { sql } = services;

  app.get<{ Querystring: { status?: string } }>('/admin/support', async (request) => {
    staffOf(request);
    const status = z
      .enum(['open', 'waiting', 'closed'])
      .default('open')
      .parse(request.query.status || undefined);
    const requests = await withService(
      sql,
      (tx) => tx`
      select s.id, s.org_id, o.name as org_name, s.email, s.subject, s.message, s.page_url, s.status,
             s.staff_notes, s.created_at, s.updated_at, p.email as assignee_email
      from callingagex.support_requests s
      left join callingagex.organizations o on o.id = s.org_id
      left join callingagex.profiles p on p.id = s.assignee
      where s.status = ${status} order by s.created_at ${status === 'closed' ? tx`desc` : tx`asc`} limit 200`,
    );
    return { requests };
  });

  app.patch<{ Params: { id: string } }>('/admin/support/:id', async (request) => {
    const staff = staffOf(request, 'users.support');
    const id = parseId(request.params.id, 'Support request');
    const body = z
      .object({
        status: z.enum(['open', 'waiting', 'closed']).optional(),
        staff_notes: z.string().max(5000).nullable().optional(),
        assign_to_me: z.boolean().optional(),
      })
      .strict()
      .parse(request.body ?? {});
    const [row] = await withService(
      sql,
      (tx) => tx`
      update callingagex.support_requests
         set status = ${body.status ?? tx`status`},
             staff_notes = ${body.staff_notes === undefined ? tx`staff_notes` : body.staff_notes},
             assignee = ${body.assign_to_me ? staff.auth.userId : tx`assignee`}
       where id = ${id} returning id, status`,
    );
    if (!row) throw new AppError('not_found', 'Support request not found');
    return { request: row };
  });
}
