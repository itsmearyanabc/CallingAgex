import { createHash, randomBytes } from 'node:crypto';
import { notify, withService } from '@agex/db';
import { AppError, maskEmail, ORG_ROLES, roleRank } from '@agex/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../auth/hooks';
import { writeAudit } from '../lib/audit';
import { parseId, requireAuth } from '../lib/request';
import type { Services } from '../services';
import { appBaseFor, brandingForOrg } from './resellers';
import { inOrg } from './orgs';

const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{40,60}$/, 'Invalid invitation link');

export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

function newToken(): string {
  return randomBytes(32).toString('base64url');
}

interface InvitationRow {
  id: string;
  org_id: string;
  org_name: string;
  org_status: string;
  email: string;
  role: string;
  expires_at: Date;
  accepted_at: Date | null;
  revoked_at: Date | null;
}

function invitationStatus(row: InvitationRow): 'valid' | 'expired' | 'revoked' | 'accepted' {
  if (row.accepted_at) return 'accepted';
  if (row.revoked_at) return 'revoked';
  if (row.expires_at.getTime() < Date.now()) return 'expired';
  return 'valid';
}

/** Routes under /orgs/:orgId/invitations (signed in, org admins). */
export const orgInvitationRoutes: FastifyPluginAsync<{ services: Services }> = async (
  app,
  { services },
) => {
  app.addHook('preHandler', authenticate(services.verifyToken));

  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/invitations', async (request) =>
    inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'members.manage' },
      async (tx, ctx) => {
        const invitations = await tx`
        select i.id, i.email, i.role, i.expires_at, i.created_at, p.email as invited_by_email,
               i.expires_at < now() as expired
        from callingagex.invitations i
        left join callingagex.profiles p on p.id = i.invited_by
        where i.org_id = ${ctx.orgId} and i.accepted_at is null and i.revoked_at is null
        order by i.created_at desc`;
        return { invitations };
      },
    ),
  );

  /** Creates (or re-issues) an invitation and returns the link to share. */
  app.post<{ Params: { orgId: string } }>('/orgs/:orgId/invitations', async (request, reply) => {
    const body = z
      .object({
        email: z.string().trim().toLowerCase().email(),
        role: z
          .enum(ORG_ROLES)
          .refine((r) => r !== 'owner', 'Owners are set by transferring ownership'),
      })
      .strict()
      .parse(request.body ?? {});
    const result = await inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'members.manage', write: true },
      async (tx, ctx) => {
        if (roleRank(body.role) > roleRank(ctx.role)) {
          throw new AppError(
            'forbidden',
            'You cannot invite someone with a higher role than yours.',
          );
        }
        const [existing] = await tx`
          select 1 from callingagex.org_members m
          join callingagex.profiles p on p.id = m.user_id
          where m.org_id = ${ctx.orgId} and p.email = ${body.email}`;
        if (existing) throw new AppError('conflict', 'This person is already a member.');

        // Re-inviting replaces any open invitation for the same email.
        await tx`
          update callingagex.invitations set revoked_at = now()
          where org_id = ${ctx.orgId} and email = ${body.email}
            and accepted_at is null and revoked_at is null`;
        const token = newToken();
        const [invitation] = await tx`
          insert into callingagex.invitations (org_id, email, role, token_hash, invited_by)
          values (${ctx.orgId}, ${body.email}, ${body.role}, ${hashToken(token)}, ${ctx.auth.userId})
          returning id, email, role, expires_at, created_at`;
        await writeAudit(tx, request, {
          actorType: 'customer',
          actorUserId: ctx.auth.userId,
          orgId: ctx.orgId,
          action: 'org.invitation_created',
          targetType: 'invitation',
          targetId: invitation!.id,
          after: { email: body.email, role: body.role },
        });
        return {
          invitation,
          // Shown once to the inviter. Emailing it automatically arrives with the email provider.
          // Branding is read on the service connection (customers can't read that table).
          invite_url: `${appBaseFor(services, await withService(services.sql, (stx) => brandingForOrg(stx, ctx.orgId)))}/invite/${token}`,
        };
      },
    );
    return reply.status(201).send(result);
  });

  app.delete<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/invitations/:id',
    async (request, reply) => {
      const id = parseId(request.params.id, 'Invitation');
      await inOrg(
        services,
        request,
        request.params.orgId,
        { permission: 'members.manage', write: true },
        async (tx, ctx) => {
          const [row] = await tx`
            update callingagex.invitations set revoked_at = now()
            where id = ${id} and org_id = ${ctx.orgId} and accepted_at is null and revoked_at is null
            returning email`;
          if (!row) throw new AppError('not_found', 'Invitation not found');
          await writeAudit(tx, request, {
            actorType: 'customer',
            actorUserId: ctx.auth.userId,
            orgId: ctx.orgId,
            action: 'org.invitation_revoked',
            targetType: 'invitation',
            targetId: id,
            before: { email: row.email },
          });
        },
      );
      return reply.status(204).send();
    },
  );
};

/** Public preview + signed-in acceptance of an invitation link. */
export const invitationRoutes: FastifyPluginAsync<{ services: Services }> = async (
  app,
  { services },
) => {
  const { sql } = services;

  const findByToken = async (token: string) => {
    const [row] = await withService(
      sql,
      (tx) => tx<InvitationRow[]>`
        select i.id, i.org_id, o.name as org_name, o.status as org_status, i.email, i.role,
               i.expires_at, i.accepted_at, i.revoked_at
        from callingagex.invitations i
        join callingagex.organizations o on o.id = i.org_id
        where i.token_hash = ${hashToken(token)}`,
    );
    return row ?? null;
  };

  /** No sign-in needed: lets the invite page say "ABC Motors invited you as Manager". */
  app.get<{ Querystring: { token?: string } }>(
    '/invitations/preview',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request) => {
      const token = tokenSchema.parse(request.query.token);
      const row = await findByToken(token);
      if (!row) throw new AppError('not_found', 'This invitation link is not valid.');
      return {
        organization_name: row.org_name,
        role: row.role,
        email_hint: maskEmail(row.email),
        status: invitationStatus(row),
      };
    },
  );

  app.post(
    '/invitations/accept',
    {
      preHandler: authenticate(services.verifyToken),
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    },
    async (request) => {
      const auth = requireAuth(request);
      const { token } = z
        .object({ token: tokenSchema })
        .strict()
        .parse(request.body ?? {});
      return withService(sql, async (tx) => {
        const [row] = await tx<InvitationRow[]>`
          select i.id, i.org_id, o.name as org_name, o.status as org_status, i.email, i.role,
                 i.expires_at, i.accepted_at, i.revoked_at
          from callingagex.invitations i
          join callingagex.organizations o on o.id = i.org_id
          where i.token_hash = ${hashToken(token)}
          for update of i`;
        if (!row) throw new AppError('not_found', 'This invitation link is not valid.');
        const status = invitationStatus(row);
        if (status !== 'valid') {
          const messages = {
            expired: 'This invitation has expired. Ask for a new one.',
            revoked: 'This invitation was cancelled.',
            accepted: 'This invitation has already been used.',
          } as const;
          throw new AppError('conflict', messages[status]);
        }
        if (row.org_status !== 'active') {
          throw new AppError('org_suspended', 'This organization is not accepting new members.');
        }
        if (row.email.toLowerCase() !== auth.email) {
          throw new AppError(
            'forbidden',
            `This invitation was sent to ${maskEmail(row.email)}. Sign in with that email to accept it.`,
          );
        }
        await tx`insert into callingagex.profiles (id, email) values (${auth.userId}, ${auth.email})
                 on conflict (id) do nothing`;
        // A reseller creates client organizations without members: the first person in owns it.
        const [first] = await tx<{ first: boolean }[]>`
          select (o.type = 'reseller_client'
                  and not exists (select 1 from callingagex.org_members m where m.org_id = o.id)) as first
          from callingagex.organizations o where o.id = ${row.org_id}`;
        const role = first?.first ? 'owner' : row.role;
        await tx`insert into callingagex.org_members (org_id, user_id, role, invited_by)
                 select ${row.org_id}, ${auth.userId}, ${role}::callingagex.org_role, invited_by
                 from callingagex.invitations where id = ${row.id}
                 on conflict (org_id, user_id) do nothing`;
        await tx`update callingagex.invitations set accepted_at = now(), accepted_by = ${auth.userId}
                 where id = ${row.id}`;
        await notify(tx, {
          orgId: row.org_id,
          minRole: 'admin',
          type: 'team.member_joined',
          title: `${auth.email} joined as ${role}`,
          link: '/app/team',
        });
        await writeAudit(tx, request, {
          actorType: 'customer',
          actorUserId: auth.userId,
          orgId: row.org_id,
          action: 'org.invitation_accepted',
          targetType: 'invitation',
          targetId: row.id,
          after: { role },
        });
        return { organization_id: row.org_id, organization_name: row.org_name, role };
      });
    },
  );
};
