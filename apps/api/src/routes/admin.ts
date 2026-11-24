import { withService, type Sql } from '@agex/db';
import {
  AppError,
  STAFF_ROLES,
  staffCan,
  type StaffPermission,
  type StaffRole,
} from '@agex/shared';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../auth/hooks';
import type { AuthClaims } from '../auth/verify';
import { writeAudit } from '../lib/audit';
import { decodeCursor, diff, encodeCursor, parseId, requireAuth, setClause } from '../lib/request';
import type { Services } from '../services';
import { registerAdminAgents } from './admin-agents';
import { registerAdminBilling } from './admin-billing';
import { registerAdminCalling, registerAdminSupport } from './admin-calling';
import { registerAdminPayments } from './payments';
import { registerAdminResellers } from './resellers';
import {
  registerAdminEntitlements,
  registerAdminLeads,
  registerAdminOverview,
} from './admin-overview';

interface StaffContext {
  auth: AuthClaims;
  role: StaffRole;
}

const reasonSchema = z.object({ reason: z.string().trim().min(5).max(1000) }).strict();

/** Short-lived cache so every admin request doesn't hit the database for the staff check. */
class StaffCache {
  private entries = new Map<string, { role: StaffRole | null; at: number }>();
  constructor(private readonly ttlMs = 30_000) {}

  async get(sql: Sql, userId: string): Promise<StaffRole | null> {
    const hit = this.entries.get(userId);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.role;
    const [row] = await withService(
      sql,
      (tx) => tx<{ role: StaffRole }[]>`
        select role from callingagex.platform_staff where user_id = ${userId} and is_active`,
    );
    const role = row?.role ?? null;
    this.entries.set(userId, { role, at: Date.now() });
    return role;
  }

  invalidate(userId?: string): void {
    if (userId) this.entries.delete(userId);
    else this.entries.clear();
  }
}

export const adminRoutes: FastifyPluginAsync<{ services: Services }> = async (
  app,
  { services },
) => {
  const { sql, authAdmin } = services;
  const cache = new StaffCache();

  app.addHook('preHandler', authenticate(services.verifyToken));

  /**
   * Staff check for every admin route. Non-staff get 404 (the admin area isn't advertised).
   * Everything except /session also requires a completed second factor (aal2).
   */
  app.addHook('preHandler', async (request) => {
    const auth = requireAuth(request);
    const role = await cache.get(sql, auth.userId);
    if (!role) throw new AppError('not_found', 'Route not found');
    const isSession = request.routeOptions.url?.endsWith('/admin/session');
    if (!isSession && auth.aal !== 'aal2') {
      throw new AppError(
        'mfa_required',
        'Complete two-factor authentication to use the admin panel.',
      );
    }
    (request as FastifyRequest & { staff: StaffContext }).staff = { auth, role };
  });

  const staffOf = (request: FastifyRequest, permission: StaffPermission = 'admin.view') => {
    const staff = (request as FastifyRequest & { staff?: StaffContext }).staff;
    if (!staff) throw new AppError('not_found', 'Route not found');
    if (!staffCan(staff.role, permission)) {
      throw new AppError('forbidden', 'Your staff role does not allow this.');
    }
    return staff;
  };

  app.get('/admin/session', async (request) => {
    const staff = staffOf(request);
    await withService(
      sql,
      (tx) => tx`
        update callingagex.platform_staff set last_login_at = now()
        where user_id = ${staff.auth.userId}
          and (last_login_at is null or last_login_at < now() - interval '5 minutes')`,
    );
    return {
      staff: { user_id: staff.auth.userId, email: staff.auth.email, role: staff.role },
      mfa: { required: true, satisfied: staff.auth.aal === 'aal2' },
    };
  });

  // ------------------------------------------------------------------------------ organizations
  app.get<{ Querystring: { q?: string; status?: string; cursor?: string; limit?: string } }>(
    '/admin/orgs',
    async (request) => {
      staffOf(request);
      const q = z.string().trim().max(100).optional().parse(request.query.q) || null;
      const status = z
        .enum(['active', 'suspended', 'closed'])
        .optional()
        .parse(request.query.status || undefined);
      const limit = z.coerce.number().int().min(1).max(100).default(50).parse(request.query.limit);
      const after = decodeCursor(
        request.query.cursor,
        z.object({ c: z.string(), i: z.string().uuid() }),
      );
      const rows = await withService(
        sql,
        (tx) => tx<{ id: string; created_at: Date }[]>`
        select o.id, o.name, o.slug, o.type, o.status, o.industry, o.gstin, o.created_at,
               (select count(*)::int from callingagex.org_members m where m.org_id = o.id) as member_count,
               (select p.email from callingagex.org_members m
                  join callingagex.profiles p on p.id = m.user_id
                 where m.org_id = o.id and m.role = 'owner' order by m.created_at limit 1) as owner_email
        from callingagex.organizations o
        where true
          ${status ? tx`and o.status = ${status}` : tx``}
          ${
            q
              ? tx`and (o.name ilike ${`%${q}%`} or o.slug ilike ${`%${q}%`} or o.gstin ilike ${`%${q}%`}
                       or exists (select 1 from callingagex.org_members m
                                  join callingagex.profiles p on p.id = m.user_id
                                  where m.org_id = o.id and p.email ilike ${`%${q}%`}))`
              : tx``
          }
          ${after ? tx`and (o.created_at, o.id) < (${after.c}::timestamptz, ${after.i}::uuid)` : tx``}
        order by o.created_at desc, o.id desc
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

  app.get<{ Params: { id: string } }>('/admin/orgs/:id', async (request) => {
    staffOf(request);
    const id = parseId(request.params.id, 'Organization');
    return withService(sql, async (tx) => {
      const [organization] = await tx`select * from callingagex.organizations where id = ${id}`;
      if (!organization) throw new AppError('not_found', 'Organization not found');
      const [settings] = await tx`
        select *, to_char(calling_window_start, 'HH24:MI') as calling_window_start,
               to_char(calling_window_end, 'HH24:MI') as calling_window_end
        from callingagex.org_settings where org_id = ${id}`;
      const members = await tx`
        select m.user_id, m.role, m.created_at as joined_at, p.email, p.full_name, p.last_seen_at
        from callingagex.org_members m left join callingagex.profiles p on p.id = m.user_id
        where m.org_id = ${id} order by m.created_at`;
      const activity = await tx`
        select id, occurred_at, actor_type, actor_user_id, action, target_type, target_id, reason
        from callingagex.audit_logs where org_id = ${id} order by id desc limit 25`;
      return { organization, settings, members, activity };
    });
  });

  const setOrgStatus =
    (to: 'active' | 'suspended') => async (request: FastifyRequest<{ Params: { id: string } }>) => {
      const staff = staffOf(request, 'orgs.suspend');
      const id = parseId(request.params.id, 'Organization');
      const { reason } = reasonSchema.parse(request.body ?? {});
      return withService(sql, async (tx) => {
        const [before] = await tx<{ status: string }[]>`
          select status from callingagex.organizations where id = ${id} for update`;
        if (!before) throw new AppError('not_found', 'Organization not found');
        if (before.status === 'closed') throw new AppError('conflict', 'Organization is closed.');
        if (before.status === to) return { status: to, changed: false };
        await tx`update callingagex.organizations
                 set status = ${to}, suspended_reason = ${to === 'suspended' ? reason : null}
                 where id = ${id}`;
        await writeAudit(tx, request, {
          actorType: 'staff',
          actorUserId: staff.auth.userId,
          orgId: id,
          action: to === 'suspended' ? 'admin.org_suspended' : 'admin.org_unsuspended',
          targetType: 'organization',
          targetId: id,
          reason,
          before: { status: before.status },
          after: { status: to },
        });
        return { status: to, changed: true };
      });
    };

  app.post<{ Params: { id: string } }>('/admin/orgs/:id/suspend', setOrgStatus('suspended'));
  app.post<{ Params: { id: string } }>('/admin/orgs/:id/unsuspend', setOrgStatus('active'));

  // ------------------------------------------------------------------------------ users
  app.get<{ Querystring: { page?: string; per_page?: string; q?: string } }>(
    '/admin/users',
    async (request) => {
      staffOf(request);
      const page = z.coerce.number().int().min(1).max(10_000).default(1).parse(request.query.page);
      const perPage = z.coerce
        .number()
        .int()
        .min(1)
        .max(200)
        .default(50)
        .parse(request.query.per_page);
      const q = (request.query.q ?? '').trim().toLowerCase();
      const users = q
        ? await (async () => {
            const found = await authAdmin.findUserByEmail(q);
            return found ? [found] : [];
          })()
        : await authAdmin.listUsers(page, perPage);
      const ids = users.map((u) => u.id);
      const extra = ids.length
        ? await withService(
            sql,
            (tx) => tx<{ user_id: string; organizations: unknown; staff_role: string | null }[]>`
            select u.id as user_id,
                   coalesce((select json_agg(json_build_object('id', o.id, 'name', o.name, 'role', m.role))
                             from callingagex.org_members m
                             join callingagex.organizations o on o.id = m.org_id
                             where m.user_id = u.id), '[]'::json) as organizations,
                   (select s.role::text from callingagex.platform_staff s
                     where s.user_id = u.id and s.is_active) as staff_role
            from unnest(${tx.array(ids)}::uuid[]) as u(id)`,
          )
        : [];
      const byId = new Map(extra.map((row) => [row.user_id, row]));
      return {
        page,
        per_page: perPage,
        items: users.map((u) => ({
          ...u,
          organizations: byId.get(u.id)?.organizations ?? [],
          staff_role: byId.get(u.id)?.staff_role ?? null,
        })),
      };
    },
  );

  app.get<{ Params: { id: string } }>('/admin/users/:id', async (request) => {
    staffOf(request);
    const id = parseId(request.params.id, 'User');
    const user = await authAdmin.getUser(id);
    if (!user) throw new AppError('not_found', 'User not found');
    const factors = await authAdmin.listFactors(id);
    const [extra] = await withService(
      sql,
      (tx) => tx`
      select (select row_to_json(p) from callingagex.profiles p where p.id = ${id}) as profile,
             coalesce((select json_agg(json_build_object('id', o.id, 'name', o.name, 'status', o.status, 'role', m.role))
                       from callingagex.org_members m join callingagex.organizations o on o.id = m.org_id
                       where m.user_id = ${id}), '[]'::json) as organizations,
             (select row_to_json(s) from callingagex.platform_staff s where s.user_id = ${id}) as staff`,
    );
    return {
      user,
      mfa_factors: factors.map((f) => ({ id: f.id, type: f.factor_type, status: f.status })),
      ...extra,
    };
  });

  app.post<{ Params: { id: string } }>('/admin/users/:id/reset-mfa', async (request) => {
    const staff = staffOf(request, 'users.support');
    const id = parseId(request.params.id, 'User');
    const { reason } = reasonSchema.parse(request.body ?? {});
    if (id === staff.auth.userId) {
      throw new AppError(
        'forbidden',
        'Ask another administrator to reset your own two-factor authentication.',
      );
    }
    const factors = await authAdmin.listFactors(id);
    for (const factor of factors) await authAdmin.deleteFactor(id, factor.id);
    await withService(sql, (tx) =>
      writeAudit(tx, request, {
        actorType: 'staff',
        actorUserId: staff.auth.userId,
        action: 'admin.user_mfa_reset',
        targetType: 'user',
        targetId: id,
        reason,
        after: { factors_removed: factors.length },
      }),
    );
    return { factors_removed: factors.length };
  });

  // ------------------------------------------------------------------------------ staff
  app.get('/admin/staff', async (request) => {
    staffOf(request);
    const staff = await withService(
      sql,
      (tx) => tx`
      select s.user_id, s.role, s.is_active, s.last_login_at, s.created_at, p.email, p.full_name
      from callingagex.platform_staff s left join callingagex.profiles p on p.id = s.user_id
      order by s.is_active desc, s.created_at`,
    );
    return { staff };
  });

  app.post('/admin/staff', async (request, reply) => {
    const actor = staffOf(request, 'staff.manage');
    const body = z
      .object({ email: z.string().trim().toLowerCase().email(), role: z.enum(STAFF_ROLES) })
      .strict()
      .parse(request.body ?? {});
    let user = await authAdmin.findUserByEmail(body.email);
    let invited = false;
    if (!user) {
      user = await authAdmin.inviteUser(
        body.email,
        `${services.appUrl.replace(/\/$/, '')}/admin/login`,
      );
      invited = true;
    }
    const target = user;
    const result = await withService(sql, async (tx) => {
      await tx`insert into callingagex.profiles (id, email) values (${target.id}, ${target.email})
               on conflict (id) do nothing`;
      const [row] = await tx`
        insert into callingagex.platform_staff (user_id, role, created_by)
        values (${target.id}, ${body.role}, ${actor.auth.userId})
        on conflict (user_id) do update set role = excluded.role, is_active = true
        returning user_id, role, is_active`;
      await writeAudit(tx, request, {
        actorType: 'staff',
        actorUserId: actor.auth.userId,
        action: 'admin.staff_added',
        targetType: 'user',
        targetId: target.id,
        after: { email: body.email, role: body.role, invited },
      });
      return row;
    });
    cache.invalidate(target.id);
    return reply.status(201).send({ staff: { ...result, email: body.email }, invited });
  });

  app.patch<{ Params: { userId: string } }>('/admin/staff/:userId', async (request) => {
    const actor = staffOf(request, 'staff.manage');
    const userId = parseId(request.params.userId, 'Staff member');
    const body = z
      .object({ role: z.enum(STAFF_ROLES).optional(), is_active: z.boolean().optional() })
      .strict()
      .parse(request.body ?? {});
    if (userId === actor.auth.userId) {
      throw new AppError('forbidden', 'You cannot change your own staff access.');
    }
    const result = await withService(sql, async (tx) => {
      const [before] = await tx<{ role: StaffRole; is_active: boolean }[]>`
        select role, is_active from callingagex.platform_staff where user_id = ${userId} for update`;
      if (!before) throw new AppError('not_found', 'Staff member not found');
      const after = {
        role: body.role ?? before.role,
        is_active: body.is_active ?? before.is_active,
      };
      const removesSuperAdmin =
        before.role === 'super_admin' &&
        before.is_active &&
        (after.role !== 'super_admin' || !after.is_active);
      if (removesSuperAdmin) {
        const [others] = await tx<{ n: number }[]>`
          select count(*)::int as n from callingagex.platform_staff
          where role = 'super_admin' and is_active and user_id <> ${userId}`;
        const n = others?.n ?? 0;
        if (n === 0) throw new AppError('conflict', 'At least one active super admin must remain.');
      }
      await tx`update callingagex.platform_staff set role = ${after.role}, is_active = ${after.is_active}
               where user_id = ${userId}`;
      const changes = diff(before, after);
      if (changes) {
        await writeAudit(tx, request, {
          actorType: 'staff',
          actorUserId: actor.auth.userId,
          action: 'admin.staff_updated',
          targetType: 'user',
          targetId: userId,
          ...changes,
        });
      }
      return after;
    });
    cache.invalidate(userId);
    return { staff: { user_id: userId, ...result } };
  });

  // ------------------------------------------------------------------------------ audit log
  app.get<{
    Querystring: {
      org_id?: string;
      action?: string;
      actor_user_id?: string;
      cursor?: string;
      limit?: string;
    };
  }>('/admin/audit-logs', async (request) => {
    staffOf(request);
    const orgId = request.query.org_id ? parseId(request.query.org_id, 'Organization') : null;
    const actor = request.query.actor_user_id ? parseId(request.query.actor_user_id, 'User') : null;
    const action = z.string().trim().max(100).optional().parse(request.query.action) || null;
    const limit = z.coerce.number().int().min(1).max(200).default(50).parse(request.query.limit);
    const after = decodeCursor(request.query.cursor, z.number().int().positive());
    const rows = await withService(
      sql,
      (tx) => tx<{ id: string }[]>`
        select a.*, p.email as actor_email, o.name as org_name
        from callingagex.audit_logs a
        left join callingagex.profiles p on p.id = a.actor_user_id
        left join callingagex.organizations o on o.id = a.org_id
        where true
          ${orgId ? tx`and a.org_id = ${orgId}` : tx``}
          ${actor ? tx`and a.actor_user_id = ${actor}` : tx``}
          ${action ? tx`and a.action like ${`${action}%`}` : tx``}
          ${after ? tx`and a.id < ${after}` : tx``}
        order by a.id desc limit ${limit + 1}`,
    );
    const page = rows.slice(0, limit);
    return {
      items: page,
      next_cursor: rows.length > limit ? encodeCursor(Number(page[page.length - 1]!.id)) : null,
    };
  });

  registerAdminBilling(app, services, staffOf);
  registerAdminAgents(app, services, staffOf);
  registerAdminCalling(app, services, staffOf);
  registerAdminSupport(app, services, staffOf);
  registerAdminOverview(app, services, staffOf);
  registerAdminLeads(app, services, staffOf);
  registerAdminEntitlements(app, services, staffOf);
  registerAdminPayments(app, services, staffOf);
  registerAdminResellers(app, services, staffOf);

  // ------------------------------------------------------------------------------ platform settings
  const settingsSchema = z
    .object({
      company_legal_name: z.string().trim().min(2).max(200).nullable().optional(),
      company_gstin: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Invalid GSTIN')
        .nullable()
        .optional(),
      company_state_code: z
        .string()
        .regex(/^[0-9]{2}$/)
        .nullable()
        .optional(),
      company_address: z.record(z.string().max(200)).nullable().optional(),
      bank_details: z.record(z.string().max(200)).nullable().optional(),
      receipt_prefix: z
        .string()
        .regex(/^[A-Z0-9]{2,10}$/)
        .optional(),
      support_email: z.string().trim().toLowerCase().email().nullable().optional(),
      default_rate_paise: z.number().int().min(1).max(100_000).optional(),
      gst_rate_bp: z.number().int().min(0).max(10_000).optional(),
      max_orgs_per_user: z.number().int().min(1).max(100).optional(),
    })
    .strict();

  app.get('/admin/platform-settings', async (request) => {
    staffOf(request);
    const [settings] = await withService(
      sql,
      (tx) => tx`select * from callingagex.platform_settings where id = 1`,
    );
    return { settings };
  });

  app.patch('/admin/platform-settings', async (request) => {
    const staff = staffOf(request, 'settings.manage');
    const body = settingsSchema.parse(request.body ?? {});
    const keys = Object.keys(body) as (keyof typeof body)[];
    return withService(sql, async (tx) => {
      const [before] =
        await tx`select * from callingagex.platform_settings where id = 1 for update`;
      if (keys.length) {
        const payload: Record<string, unknown> = { ...body, updated_by: staff.auth.userId };
        for (const key of ['company_address', 'bank_details'] as const) {
          if (body[key]) payload[key] = tx.json(body[key] as never);
        }
        await tx`update callingagex.platform_settings set ${setClause(tx, payload)} where id = 1`;
      }
      const [after] = await tx`select * from callingagex.platform_settings where id = 1`;
      const changes = diff(before!, Object.fromEntries(keys.map((k) => [k, after![k]])));
      if (changes) {
        await writeAudit(tx, request, {
          actorType: 'staff',
          actorUserId: staff.auth.userId,
          action: 'admin.platform_settings_updated',
          targetType: 'platform_settings',
          targetId: '1',
          ...changes,
        });
      }
      return { settings: after };
    });
  });
};
