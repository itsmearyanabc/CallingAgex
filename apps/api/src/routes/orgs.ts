import { randomBytes } from 'node:crypto';
import { withService, withUser, type Tx } from '@agex/db';
import {
  AppError,
  can,
  canChangeMemberRole,
  canRemoveMember,
  ORG_ROLES,
  type OrgPermission,
  type OrgRole,
} from '@agex/shared';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AuthClaims } from '../auth/verify';
import { authenticate } from '../auth/hooks';
import { writeAudit } from '../lib/audit';
import { decodeCursor, diff, encodeCursor, parseId, requireAuth, setClause } from '../lib/request';
import type { Services } from '../services';

export const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const roleSchema = z.enum(ORG_ROLES);
const nullableText = (max: number) => z.string().trim().min(1).max(max).nullable().optional();

const createOrgSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    industry: z.string().trim().min(1).max(80).optional(),
    state_code: z
      .string()
      .regex(/^[0-9]{2}$/, 'Two-digit GST state code')
      .optional(),
    gstin: z.string().trim().toUpperCase().regex(GSTIN, 'Invalid GSTIN').optional(),
  })
  .strict();

const addressSchema = z
  .object({
    line1: z.string().trim().min(1).max(200),
    line2: z.string().trim().max(200).optional(),
    city: z.string().trim().min(1).max(80),
    state: z.string().trim().min(1).max(80),
    pincode: z.string().regex(/^[1-9][0-9]{5}$/, 'Six-digit PIN code'),
  })
  .strict();

const updateOrgSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    industry: nullableText(80),
    state_code: z
      .string()
      .regex(/^[0-9]{2}$/)
      .nullable()
      .optional(),
    gstin: z.string().trim().toUpperCase().regex(GSTIN, 'Invalid GSTIN').nullable().optional(),
    billing_name: nullableText(200),
    billing_address: addressSchema.nullable().optional(),
  })
  .strict();

const time = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'Use HH:MM (24-hour)');
const updateSettingsSchema = z
  .object({
    calling_window_start: time.optional(),
    calling_window_end: time.optional(),
    low_balance_minutes: z.number().int().min(0).max(1_000_000).optional(),
    transcript_retention_days: z.number().int().min(30).max(1095).optional(),
    transcript_min_role: roleSchema.optional(),
    require_mfa: z.boolean().optional(),
    notify_emails: z.array(z.string().trim().toLowerCase().email()).max(10).optional(),
  })
  .strict();

const ORG_COLUMNS = `id, type, parent_org_id, name, slug, status, industry, state_code, gstin,
  billing_name, billing_address, timezone, created_at, updated_at`;
const SETTINGS_COLUMNS = `org_id, to_char(calling_window_start, 'HH24:MI') as calling_window_start,
  to_char(calling_window_end, 'HH24:MI') as calling_window_end, low_balance_minutes,
  transcript_retention_days, transcript_min_role, require_mfa, notify_emails, updated_at`;

export function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30)
    .replace(/-+$/g, '');
  return `${base.length >= 2 ? base : 'org'}-${randomBytes(3).toString('hex')}`;
}

export interface OrgContext {
  auth: AuthClaims;
  orgId: string;
  role: OrgRole;
}

/**
 * Runs `fn` as the signed-in user (RLS applies) after checking membership, permission,
 * suspension (for writes) and the organization's MFA requirement — all in one transaction.
 * Non-members get 404 so organization ids can't be probed.
 */
export async function inOrg<T>(
  services: Services,
  request: FastifyRequest,
  rawOrgId: unknown,
  options: { permission: OrgPermission; write?: boolean },
  fn: (tx: Tx, ctx: OrgContext) => Promise<T>,
): Promise<T> {
  const auth = requireAuth(request);
  const orgId = parseId(rawOrgId, 'Organization');
  return withUser(services.sql, auth.userId, async (tx) => {
    const [row] = await tx<{ role: OrgRole; status: string; require_mfa: boolean }[]>`
      select m.role, o.status, s.require_mfa
      from callingagex.org_members m
      join callingagex.organizations o on o.id = m.org_id
      join callingagex.org_settings s on s.org_id = m.org_id
      where m.org_id = ${orgId} and m.user_id = ${auth.userId}`;
    if (!row || row.status === 'closed') throw new AppError('not_found', 'Organization not found');
    if (row.require_mfa && auth.aal !== 'aal2') {
      throw new AppError('mfa_required', 'This organization requires two-factor authentication.');
    }
    if (!can(row.role, options.permission)) {
      throw new AppError('forbidden', 'You do not have permission to do this.');
    }
    if (options.write && row.status !== 'active') {
      throw new AppError('org_suspended', 'This organization is suspended. Contact support.');
    }
    return fn(tx, { auth, orgId, role: row.role });
  });
}

export const orgRoutes: FastifyPluginAsync<{ services: Services }> = async (app, { services }) => {
  const { sql } = services;
  app.addHook('preHandler', authenticate(services.verifyToken));

  /** Onboarding: create an organization; the creator becomes its owner. */
  app.post('/orgs', async (request, reply) => {
    const auth = requireAuth(request);
    const body = createOrgSchema.parse(request.body ?? {});
    const org = await withService(sql, async (tx) => {
      const [limits] = await tx<{ max: number; created: number }[]>`
        select s.max_orgs_per_user as max,
               (select count(*)::int from callingagex.organizations where created_by = ${auth.userId}) as created
        from callingagex.platform_settings s where s.id = 1`;
      if (limits && limits.created >= limits.max) {
        throw new AppError(
          'conflict',
          `You can create up to ${limits.max} organizations. Contact support to raise this limit.`,
        );
      }
      await tx`
        insert into callingagex.profiles (id, email) values (${auth.userId}, ${auth.email})
        on conflict (id) do nothing`;
      const [created] = await tx.unsafe(
        `insert into callingagex.organizations (name, slug, industry, state_code, gstin, created_by)
         values ($1, $2, $3, $4, $5, $6) returning ${ORG_COLUMNS}`,
        [
          body.name,
          slugify(body.name),
          body.industry ?? null,
          body.state_code ?? null,
          body.gstin ?? null,
          auth.userId,
        ],
      );
      await tx`insert into callingagex.org_members (org_id, user_id, role)
               values (${created!.id}, ${auth.userId}, 'owner')`;
      await tx`insert into callingagex.org_settings (org_id) values (${created!.id})`;
      await writeAudit(tx, request, {
        actorType: 'customer',
        actorUserId: auth.userId,
        orgId: created!.id,
        action: 'org.created',
        targetType: 'organization',
        targetId: created!.id,
        after: body,
      });
      return created!;
    });
    return reply.status(201).send({ organization: { ...org, role: 'owner' } });
  });

  app.get<{ Params: { orgId: string } }>('/orgs/:orgId', async (request) =>
    inOrg(services, request, request.params.orgId, { permission: 'org.view' }, async (tx, ctx) => {
      const [org] = await tx.unsafe(
        `select ${ORG_COLUMNS} from callingagex.organizations where id = $1`,
        [ctx.orgId],
      );
      return { organization: { ...org, role: ctx.role } };
    }),
  );

  app.patch<{ Params: { orgId: string } }>('/orgs/:orgId', async (request) => {
    const body = updateOrgSchema.parse(request.body ?? {});
    return inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'org.edit', write: true },
      async (tx, ctx) => {
        const keys = Object.keys(body) as (keyof typeof body)[];
        const [before] = await tx.unsafe(
          `select ${ORG_COLUMNS} from callingagex.organizations where id = $1 for update`,
          [ctx.orgId],
        );
        if (keys.length === 0) return { organization: { ...before, role: ctx.role } };
        const payload: Record<string, unknown> = {};
        for (const key of keys) {
          payload[key] =
            key === 'billing_address' && body.billing_address
              ? tx.json(body.billing_address as never)
              : (body[key] ?? null);
        }
        await tx`update callingagex.organizations set ${setClause(tx, payload)} where id = ${ctx.orgId}`;
        const [after] = await tx.unsafe(
          `select ${ORG_COLUMNS} from callingagex.organizations where id = $1`,
          [ctx.orgId],
        );
        const changes = diff(before!, after!);
        if (changes) {
          await writeAudit(tx, request, {
            actorType: 'customer',
            actorUserId: ctx.auth.userId,
            orgId: ctx.orgId,
            action: 'org.updated',
            targetType: 'organization',
            targetId: ctx.orgId,
            ...changes,
          });
        }
        return { organization: { ...after, role: ctx.role } };
      },
    );
  });

  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/settings', async (request) =>
    inOrg(services, request, request.params.orgId, { permission: 'org.view' }, async (tx, ctx) => {
      const [settings] = await tx.unsafe(
        `select ${SETTINGS_COLUMNS} from callingagex.org_settings where org_id = $1`,
        [ctx.orgId],
      );
      return { settings };
    }),
  );

  app.patch<{ Params: { orgId: string } }>('/orgs/:orgId/settings', async (request) => {
    const body = updateSettingsSchema.parse(request.body ?? {});
    return inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'settings.edit', write: true },
      async (tx, ctx) => {
        const keys = Object.keys(body) as (keyof typeof body)[];
        const [before] = await tx.unsafe(
          `select ${SETTINGS_COLUMNS} from callingagex.org_settings where org_id = $1 for update`,
          [ctx.orgId],
        );
        if (keys.length > 0) {
          const start = body.calling_window_start ?? before!.calling_window_start;
          const end = body.calling_window_end ?? before!.calling_window_end;
          if (start >= end) {
            throw new AppError('validation_failed', 'Calling window start must be before its end.');
          }
          await tx`update callingagex.org_settings set ${setClause(tx, body)} where org_id = ${ctx.orgId}`;
        }
        const [after] = await tx.unsafe(
          `select ${SETTINGS_COLUMNS} from callingagex.org_settings where org_id = $1`,
          [ctx.orgId],
        );
        const changes = diff(before!, after!);
        if (changes) {
          await writeAudit(tx, request, {
            actorType: 'customer',
            actorUserId: ctx.auth.userId,
            orgId: ctx.orgId,
            action: 'org.settings_updated',
            targetType: 'org_settings',
            targetId: ctx.orgId,
            ...changes,
          });
        }
        return { settings: after };
      },
    );
  });

  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/members', async (request) =>
    inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'members.view' },
      async (tx, ctx) => {
        const members = await tx`
        select m.user_id, m.role, m.created_at as joined_at, p.email, p.full_name
        from callingagex.org_members m
        left join callingagex.profiles p on p.id = m.user_id
        where m.org_id = ${ctx.orgId}
        order by array_position(${tx.array([...ORG_ROLES].reverse())}::text[], m.role::text), p.email`;
        return { members, your_role: ctx.role };
      },
    ),
  );

  app.patch<{ Params: { orgId: string; userId: string } }>(
    '/orgs/:orgId/members/:userId',
    async (request) => {
      const { role: newRole } = z
        .object({ role: roleSchema })
        .strict()
        .parse(request.body ?? {});
      const userId = parseId(request.params.userId, 'Member');
      return inOrg(
        services,
        request,
        request.params.orgId,
        { permission: 'members.manage', write: true },
        async (tx, ctx) => {
          const [target] = await tx<{ role: OrgRole }[]>`
            select role from callingagex.org_members
            where org_id = ${ctx.orgId} and user_id = ${userId} for update`;
          if (!target) throw new AppError('not_found', 'Member not found');
          if (userId === ctx.auth.userId) {
            throw new AppError('forbidden', 'You cannot change your own role.');
          }
          if (!canChangeMemberRole(ctx.role, target.role, newRole)) {
            throw new AppError(
              'forbidden',
              newRole === 'owner'
                ? 'Use "transfer ownership" to make someone the owner.'
                : 'You cannot assign this role.',
            );
          }
          await tx`update callingagex.org_members set role = ${newRole}
                   where org_id = ${ctx.orgId} and user_id = ${userId}`;
          await writeAudit(tx, request, {
            actorType: 'customer',
            actorUserId: ctx.auth.userId,
            orgId: ctx.orgId,
            action: 'org.member_role_changed',
            targetType: 'user',
            targetId: userId,
            before: { role: target.role },
            after: { role: newRole },
          });
          return { member: { user_id: userId, role: newRole } };
        },
      );
    },
  );

  app.delete<{ Params: { orgId: string; userId: string } }>(
    '/orgs/:orgId/members/:userId',
    async (request, reply) => {
      const userId = parseId(request.params.userId, 'Member');
      await inOrg(
        services,
        request,
        request.params.orgId,
        { permission: 'org.view', write: true },
        async (tx, ctx) => {
          const isSelf = userId === ctx.auth.userId;
          const [target] = await tx<{ role: OrgRole }[]>`
            select role from callingagex.org_members
            where org_id = ${ctx.orgId} and user_id = ${userId} for update`;
          if (!target) throw new AppError('not_found', 'Member not found');
          if (!canRemoveMember(ctx.role, target.role, isSelf)) {
            throw new AppError('forbidden', 'You cannot remove this member.');
          }
          await tx`delete from callingagex.org_members
                   where org_id = ${ctx.orgId} and user_id = ${userId}`;
          if (!isSelf) {
            await writeAudit(tx, request, {
              actorType: 'customer',
              actorUserId: ctx.auth.userId,
              orgId: ctx.orgId,
              action: 'org.member_removed',
              targetType: 'user',
              targetId: userId,
              before: { role: target.role },
            });
          }
        },
      );
      // Leaving: the user can no longer write to this org's audit log under RLS, so log as service.
      if (userId === request.auth?.userId) {
        await withService(sql, (tx) =>
          writeAudit(tx, request, {
            actorType: 'customer',
            actorUserId: userId,
            orgId: parseId(request.params.orgId),
            action: 'org.member_left',
            targetType: 'user',
            targetId: userId,
          }),
        );
      }
      return reply.status(204).send();
    },
  );

  app.post<{ Params: { orgId: string } }>('/orgs/:orgId/transfer-ownership', async (request) => {
    const { user_id } = z
      .object({ user_id: z.string().uuid() })
      .strict()
      .parse(request.body ?? {});
    return inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'ownership.transfer', write: true },
      async (tx, ctx) => {
        if (user_id === ctx.auth.userId) {
          throw new AppError('validation_failed', 'You already own this organization.');
        }
        const [target] = await tx<{ role: OrgRole }[]>`
          select role from callingagex.org_members
          where org_id = ${ctx.orgId} and user_id = ${user_id} for update`;
        if (!target) throw new AppError('not_found', 'Member not found');
        await tx`update callingagex.org_members set role = 'owner'
                 where org_id = ${ctx.orgId} and user_id = ${user_id}`;
        await tx`update callingagex.org_members set role = 'admin'
                 where org_id = ${ctx.orgId} and user_id = ${ctx.auth.userId}`;
        await writeAudit(tx, request, {
          actorType: 'customer',
          actorUserId: ctx.auth.userId,
          orgId: ctx.orgId,
          action: 'org.ownership_transferred',
          targetType: 'user',
          targetId: user_id,
          before: { owner: ctx.auth.userId, new_owner_previous_role: target.role },
          after: { owner: user_id, previous_owner_role: 'admin' },
        });
        return { owner: user_id, your_role: 'admin' };
      },
    );
  });

  app.get<{ Params: { orgId: string }; Querystring: { cursor?: string; limit?: string } }>(
    '/orgs/:orgId/audit-logs',
    async (request) => {
      const limit = z.coerce.number().int().min(1).max(100).default(50).parse(request.query.limit);
      const after = decodeCursor(request.query.cursor, z.number().int().positive());
      return inOrg(
        services,
        request,
        request.params.orgId,
        { permission: 'audit.view' },
        async (tx, ctx) => {
          const rows = await tx<{ id: string }[]>`
            select a.id, a.occurred_at, a.actor_type, a.actor_user_id, p.email as actor_email,
                   a.action, a.target_type, a.target_id, a.reason, a.before, a.after
            from callingagex.audit_logs a
            left join callingagex.profiles p on p.id = a.actor_user_id
            where a.org_id = ${ctx.orgId} ${after ? tx`and a.id < ${after}` : tx``}
            order by a.id desc
            limit ${limit + 1}`;
          const page = rows.slice(0, limit);
          return {
            items: page,
            next_cursor:
              rows.length > limit ? encodeCursor(Number(page[page.length - 1]!.id)) : null,
          };
        },
      );
    },
  );
};
