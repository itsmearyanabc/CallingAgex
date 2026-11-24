import { randomBytes } from 'node:crypto';
import { withService, type Tx } from '@agex/db';
import { AppError } from '@agex/shared';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../auth/hooks';
import { writeAudit } from '../lib/audit';
import { parseId } from '../lib/request';
import type { Services } from '../services';
import type { StaffOf } from './admin-overview';
import { orgWrite } from './agents';
import { hashToken } from './invitations';
import { GSTIN, inOrg } from './orgs';

export interface Branding {
  brand_name: string;
  logo_url: string | null;
  primary_color: string | null;
  support_email: string | null;
  support_phone: string | null;
  website: string | null;
  custom_domain: string | null;
  domain_status: string;
}

const BRAND_COLUMNS = `brand_name, logo_url, primary_color, support_email, support_phone, website,
  custom_domain, domain_status`;

/** The brand an organization's members see: their reseller's, for reseller clients; else none. */
export async function brandingForOrg(tx: Tx, orgId: string): Promise<Branding | null> {
  const [row] = await tx.unsafe<Branding[]>(
    `select ${BRAND_COLUMNS} from callingagex.org_branding b
     join callingagex.organizations o on o.parent_org_id = b.org_id
     where o.id = $1 and o.type = 'reseller_client'`,
    [orgId],
  );
  return row ?? null;
}

/** Base URL for links a reseller's clients receive (their custom domain once it is active). */
export function appBaseFor(services: Services, branding: Branding | null): string {
  if (branding?.custom_domain && branding.domain_status === 'active') {
    return `https://${branding.custom_domain}`;
  }
  return services.appUrl.replace(/\/$/, '');
}

const brandingSchema = z
  .object({
    brand_name: z.string().trim().min(2).max(60),
    logo_url: z
      .string()
      .trim()
      .max(120_000)
      .regex(
        /^(https:\/\/|data:image\/(png|jpeg|webp|svg\+xml);base64,)/,
        'Use an https:// image URL or upload a PNG, JPEG, WebP or SVG (max ~80 KB)',
      )
      .nullable()
      .optional(),
    primary_color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #0f766e')
      .nullable()
      .optional(),
    support_email: z.string().trim().email().max(200).nullable().optional(),
    support_phone: z.string().trim().max(30).nullable().optional(),
    website: z
      .string()
      .trim()
      .max(200)
      .regex(/^https?:\/\//, 'Start with https://')
      .nullable()
      .optional(),
  })
  .strict();

const clientSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    industry: z.string().trim().max(80).optional(),
    state_code: z.string().regex(/^[0-9]{2}$/, 'Two-digit GST state code'),
    gstin: z.string().trim().toUpperCase().regex(GSTIN, 'Invalid GSTIN').optional(),
    owner_email: z.string().trim().toLowerCase().email().max(200),
    initial_minutes: z.number().int().min(0).max(10_000_000).optional(),
  })
  .strict();

const slugify = (name: string) =>
  `${
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 28) || 'client'
  }-${randomBytes(3).toString('hex')}`;

async function requireReseller(tx: Tx, orgId: string) {
  const [org] = await tx<{ type: string; status: string }[]>`
    select type, status from callingagex.organizations where id = ${orgId}`;
  if (org?.type !== 'reseller') {
    throw new AppError('forbidden', 'This is only available to reseller partners.');
  }
  return org;
}

async function requireClient(tx: Tx, resellerId: string, clientId: string) {
  const [client] = await tx<{ id: string; name: string; status: string }[]>`
    select id, name, status from callingagex.organizations
    where id = ${clientId} and parent_org_id = ${resellerId} and type = 'reseller_client'`;
  if (!client) throw new AppError('not_found', 'Client not found');
  return client;
}

export const resellerRoutes: FastifyPluginAsync<{ services: Services }> = async (
  app,
  { services },
) => {
  const { sql } = services;

  /** Branding for the host the visitor is on (a reseller's custom domain), for sign-in pages. */
  app.get<{ Querystring: { host?: string; partner?: string } }>(
    '/public/branding',
    async (request, reply) => {
      // By partner id (for a partner's API docs on our domain): brand name and logo only.
      if (request.query.partner) {
        const id = parseId(request.query.partner, 'Partner');
        reply.header('cache-control', 'public, max-age=300');
        const [row] = await withService(
          sql,
          (tx) => tx<
            { brand_name: string; logo_url: string | null; primary_color: string | null }[]
          >`
          select b.brand_name, b.logo_url, b.primary_color from callingagex.org_branding b
          join callingagex.organizations o on o.id = b.org_id and o.type = 'reseller'
          where b.org_id = ${id}`,
        );
        return { branding: row ?? null };
      }
      const host = z
        .string()
        .trim()
        .toLowerCase()
        .max(253)
        .parse(request.query.host ?? '')
        .replace(/:\d+$/, '');
      reply.header('cache-control', 'public, max-age=300');
      if (!host) return { branding: null };
      const [row] = await withService(sql, (tx) =>
        tx.unsafe<Branding[]>(
          `select ${BRAND_COLUMNS} from callingagex.org_branding
         where custom_domain = $1 and domain_status = 'active'`,
          [host],
        ),
      );
      if (!row) return { branding: null };
      const { domain_status: _s, ...pub } = row;
      return { branding: pub };
    },
  );

  app.register(async (authed) => {
    authed.addHook('preHandler', authenticate(services.verifyToken));

    /** Reseller home: branding, wholesale wallet and every client with its balance and usage. */
    authed.get<{ Params: { orgId: string } }>('/orgs/:orgId/reseller', async (request) => {
      const ctx = await inOrg(
        services,
        request,
        request.params.orgId,
        { permission: 'reseller.view' },
        async (_tx, c) => c,
      );
      return withService(sql, async (tx) => {
        await requireReseller(tx, ctx.orgId);
        const [branding] = await tx.unsafe<Branding & { domain_note: string | null }[]>(
          `select ${BRAND_COLUMNS}, domain_note from callingagex.org_branding where org_id = $1`,
          [ctx.orgId],
        );
        const [wallet] = await tx`
          select available_minutes, held_minutes, deficit_minutes from callingagex.wallets where org_id = ${ctx.orgId}`;
        const clients = await tx`
          select o.id, o.name, o.status, o.created_at, w.available_minutes, w.deficit_minutes,
                 (select count(*)::int from callingagex.org_members m where m.org_id = o.id) as members,
                 (select coalesce(sum(s.billed_minutes), 0)::int from callingagex.call_stats_hourly s
                   where s.org_id = o.id and s.hour_ist > now() - interval '30 days') as minutes_30d,
                 (select max(c.provider_created_at) from callingagex.calls c where c.org_id = o.id) as last_call_at,
                 (select i.email from callingagex.invitations i
                   where i.org_id = o.id and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
                   order by i.created_at desc limit 1) as pending_invite
          from callingagex.organizations o
          join callingagex.wallets w on w.org_id = o.id
          where o.parent_org_id = ${ctx.orgId} and o.type = 'reseller_client'
          order by o.created_at desc`;
        return {
          branding: branding ?? null,
          wallet,
          clients,
          cname_target: services.customDomainTarget ?? null,
        };
      });
    });

    authed.put<{ Params: { orgId: string } }>('/orgs/:orgId/reseller/branding', async (request) => {
      const body = brandingSchema.parse(request.body ?? {});
      return orgWrite(
        services,
        request,
        request.params.orgId,
        'reseller.manage',
        async (tx, ctx) => {
          await requireReseller(tx, ctx.orgId);
          const [before] =
            await tx`select brand_name, primary_color, support_email from callingagex.org_branding where org_id = ${ctx.orgId}`;
          await tx`
          insert into callingagex.org_branding (org_id, brand_name, logo_url, primary_color, support_email,
            support_phone, website, updated_by)
          values (${ctx.orgId}, ${body.brand_name}, ${body.logo_url ?? null}, ${body.primary_color ?? null},
                  ${body.support_email ?? null}, ${body.support_phone ?? null}, ${body.website ?? null}, ${ctx.auth.userId})
          on conflict (org_id) do update set brand_name = excluded.brand_name, logo_url = excluded.logo_url,
            primary_color = excluded.primary_color, support_email = excluded.support_email,
            support_phone = excluded.support_phone, website = excluded.website,
            updated_by = excluded.updated_by, updated_at = now()`;
          await writeAudit(tx, request, {
            actorType: 'customer',
            actorUserId: ctx.auth.userId,
            orgId: ctx.orgId,
            action: 'reseller.branding_updated',
            targetType: 'organization',
            targetId: ctx.orgId,
            before: before ?? null,
            after: {
              brand_name: body.brand_name,
              primary_color: body.primary_color ?? null,
              support_email: body.support_email ?? null,
            },
          });
          return { saved: true };
        },
      );
    });

    /** Requests a custom domain (e.g. app.yourbrand.com); our team activates it after DNS is set. */
    authed.put<{ Params: { orgId: string } }>('/orgs/:orgId/reseller/domain', async (request) => {
      const { custom_domain } = z
        .object({
          custom_domain: z
            .string()
            .trim()
            .toLowerCase()
            .regex(
              /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/,
              'Enter a domain like app.yourbrand.com',
            )
            .max(200)
            .nullable(),
        })
        .strict()
        .parse(request.body ?? {});
      if (custom_domain && /(^|\.)armedias\.com$/.test(custom_domain)) {
        throw new AppError('validation_failed', 'Use a domain you own.');
      }
      return orgWrite(
        services,
        request,
        request.params.orgId,
        'reseller.manage',
        async (tx, ctx) => {
          await requireReseller(tx, ctx.orgId);
          const [row] = await tx`
          update callingagex.org_branding
             set custom_domain = ${custom_domain}, domain_status = ${custom_domain ? 'pending' : 'none'},
                 domain_note = null, domain_checked_at = null, updated_by = ${ctx.auth.userId}, updated_at = now()
           where org_id = ${ctx.orgId} returning org_id`;
          if (!row) throw new AppError('conflict', 'Save your branding first.');
          await writeAudit(tx, request, {
            actorType: 'customer',
            actorUserId: ctx.auth.userId,
            orgId: ctx.orgId,
            action: 'reseller.domain_requested',
            targetType: 'organization',
            targetId: ctx.orgId,
            after: { custom_domain },
          });
          return {
            custom_domain,
            domain_status: custom_domain ? 'pending' : 'none',
            cname_target: services.customDomainTarget ?? null,
          };
        },
      );
    });

    /** Creates a client organization and an invitation for its first person (who becomes the owner). */
    authed.post<{ Params: { orgId: string } }>(
      '/orgs/:orgId/reseller/clients',
      async (request, reply) => {
        const body = clientSchema.parse(request.body ?? {});
        const gstin = body.gstin ?? null;
        const result = await orgWrite(
          services,
          request,
          request.params.orgId,
          'reseller.manage',
          async (tx, ctx) => {
            await requireReseller(tx, ctx.orgId);
            const [count] = await tx<{ n: number }[]>`
          select count(*)::int as n from callingagex.organizations where parent_org_id = ${ctx.orgId}`;
            if (count!.n >= 500)
              throw new AppError('conflict', 'Contact support to add more than 500 clients.');
            const [client] = await tx<{ id: string; name: string }[]>`
          insert into callingagex.organizations (name, slug, industry, state_code, gstin, created_by, type, parent_org_id)
          values (${body.name}, ${slugify(body.name)}, ${body.industry ?? null}, ${body.state_code}, ${gstin},
                  ${ctx.auth.userId}, 'reseller_client', ${ctx.orgId})
          returning id, name`;
            await tx`insert into callingagex.org_settings (org_id) values (${client!.id})`;
            const token = randomBytes(32).toString('base64url');
            await tx`
          insert into callingagex.invitations (org_id, email, role, token_hash, invited_by)
          values (${client!.id}, ${body.owner_email}, 'admin', ${hashToken(token)}, ${ctx.auth.userId})`;
            if (body.initial_minutes) {
              await tx`select callingagex.transfer_minutes(${ctx.orgId}, ${client!.id}, ${body.initial_minutes},
                   ${`reseller-initial:${client!.id}`}, 'customer', ${ctx.auth.userId}, 'Opening balance')`;
            }
            await writeAudit(tx, request, {
              actorType: 'customer',
              actorUserId: ctx.auth.userId,
              orgId: ctx.orgId,
              action: 'reseller.client_created',
              targetType: 'organization',
              targetId: client!.id,
              after: {
                name: body.name,
                owner_email: body.owner_email,
                initial_minutes: body.initial_minutes ?? 0,
              },
            });
            const branding = await brandingForOrg(tx, client!.id);
            return {
              client: client!,
              invite_url: `${appBaseFor(services, branding)}/invite/${token}`,
            };
          },
        );
        return reply.status(201).send(result);
      },
    );

    /** Moves minutes to a client, or takes unused minutes back. */
    authed.post<{ Params: { orgId: string; clientId: string } }>(
      '/orgs/:orgId/reseller/clients/:clientId/transfer',
      async (request) => {
        const clientId = parseId(request.params.clientId, 'Client');
        const body = z
          .object({
            minutes: z.number().int().min(1).max(10_000_000),
            direction: z.enum(['to_client', 'from_client']),
            note: z.string().trim().max(300).optional(),
            idempotency_key: z.string().trim().min(8).max(100).optional(),
          })
          .strict()
          .parse(request.body ?? {});
        return orgWrite(
          services,
          request,
          request.params.orgId,
          'reseller.manage',
          async (tx, ctx) => {
            await requireReseller(tx, ctx.orgId);
            const client = await requireClient(tx, ctx.orgId, clientId);
            const [from, to] =
              body.direction === 'to_client' ? [ctx.orgId, client.id] : [client.id, ctx.orgId];
            const key = `reseller-transfer:${body.idempotency_key ?? randomBytes(12).toString('hex')}`;
            await tx`select callingagex.transfer_minutes(${from}, ${to}, ${body.minutes}, ${key}, 'customer',
                   ${ctx.auth.userId}, ${body.note ?? (body.direction === 'to_client' ? 'Minutes from your provider' : 'Minutes returned to your provider')})`;
            await writeAudit(tx, request, {
              actorType: 'customer',
              actorUserId: ctx.auth.userId,
              orgId: ctx.orgId,
              action:
                body.direction === 'to_client'
                  ? 'reseller.minutes_given'
                  : 'reseller.minutes_taken_back',
              targetType: 'organization',
              targetId: client.id,
              after: { minutes: body.minutes, note: body.note ?? null },
            });
            const wallets = await tx`
            select org_id, available_minutes from callingagex.wallets where org_id in (${ctx.orgId}, ${client.id})`;
            return {
              reseller_available: wallets.find((w) => w.org_id === ctx.orgId)!.available_minutes,
              client_available: wallets.find((w) => w.org_id === client.id)!.available_minutes,
            };
          },
        );
      },
    );

    /** A fresh invitation link into a client organization (e.g. the first one expired). */
    authed.post<{ Params: { orgId: string; clientId: string } }>(
      '/orgs/:orgId/reseller/clients/:clientId/invitations',
      async (request, reply) => {
        const clientId = parseId(request.params.clientId, 'Client');
        const body = z
          .object({
            email: z.string().trim().toLowerCase().email().max(200),
            role: z.enum(['admin', 'manager', 'member', 'viewer']).default('admin'),
          })
          .strict()
          .parse(request.body ?? {});
        const result = await orgWrite(
          services,
          request,
          request.params.orgId,
          'reseller.manage',
          async (tx, ctx) => {
            await requireReseller(tx, ctx.orgId);
            const client = await requireClient(tx, ctx.orgId, clientId);
            await tx`update callingagex.invitations set revoked_at = now()
                   where org_id = ${client.id} and email = ${body.email} and accepted_at is null and revoked_at is null`;
            const token = randomBytes(32).toString('base64url');
            await tx`
            insert into callingagex.invitations (org_id, email, role, token_hash, invited_by)
            values (${client.id}, ${body.email}, ${body.role}, ${hashToken(token)}, ${ctx.auth.userId})`;
            await writeAudit(tx, request, {
              actorType: 'customer',
              actorUserId: ctx.auth.userId,
              orgId: ctx.orgId,
              action: 'reseller.client_invited',
              targetType: 'organization',
              targetId: client.id,
              after: { email: body.email, role: body.role },
            });
            const branding = await brandingForOrg(tx, client.id);
            return { invite_url: `${appBaseFor(services, branding)}/invite/${token}` };
          },
        );
        return reply.status(201).send(result);
      },
    );

    /** Pause or restore a client (e.g. they haven't paid you). Suspended clients can't start calls. */
    authed.post<{ Params: { orgId: string; clientId: string } }>(
      '/orgs/:orgId/reseller/clients/:clientId/status',
      async (request) => {
        const clientId = parseId(request.params.clientId, 'Client');
        const body = z
          .object({
            status: z.enum(['active', 'suspended']),
            reason: z.string().trim().min(5).max(300),
          })
          .strict()
          .parse(request.body ?? {});
        return orgWrite(
          services,
          request,
          request.params.orgId,
          'reseller.manage',
          async (tx, ctx) => {
            await requireReseller(tx, ctx.orgId);
            const client = await requireClient(tx, ctx.orgId, clientId);
            await tx`update callingagex.organizations set status = ${body.status},
                   suspended_reason = ${body.status === 'suspended' ? body.reason : null} where id = ${client.id}`;
            if (body.status === 'suspended') {
              await tx`update callingagex.campaigns set status = 'paused'
                     where org_id = ${client.id} and status in ('running', 'scheduled')`;
            }
            await writeAudit(tx, request, {
              actorType: 'customer',
              actorUserId: ctx.auth.userId,
              orgId: ctx.orgId,
              action:
                body.status === 'suspended'
                  ? 'reseller.client_suspended'
                  : 'reseller.client_restored',
              targetType: 'organization',
              targetId: client.id,
              reason: body.reason,
            });
            return { status: body.status };
          },
        );
      },
    );
  });
};

export function registerAdminResellers(app: FastifyInstance, services: Services, staffOf: StaffOf) {
  const { sql } = services;

  app.get('/admin/resellers', async (request) => {
    staffOf(request);
    const resellers = await withService(
      sql,
      (tx) => tx`
        select o.id, o.name, o.status, b.brand_name, b.custom_domain, b.domain_status, b.domain_note,
               w.available_minutes,
               (select count(*)::int from callingagex.organizations c where c.parent_org_id = o.id) as clients,
               (select coalesce(sum(cw.available_minutes), 0)::int from callingagex.organizations c
                 join callingagex.wallets cw on cw.org_id = c.id where c.parent_org_id = o.id) as client_minutes
        from callingagex.organizations o
        join callingagex.wallets w on w.org_id = o.id
        left join callingagex.org_branding b on b.org_id = o.id
        where o.type = 'reseller' order by o.name`,
    );
    return { resellers, cname_target: services.customDomainTarget ?? null };
  });

  /** Turns a direct customer into a reseller partner (or back, if it has no clients). */
  app.put<{ Params: { id: string } }>('/admin/orgs/:id/reseller', async (request) => {
    const staff = staffOf(request, 'orgs.entitlements');
    const id = parseId(request.params.id, 'Organization');
    const body = z
      .object({ reseller: z.boolean(), reason: z.string().trim().min(5).max(500) })
      .strict()
      .parse(request.body ?? {});
    return withService(sql, async (tx) => {
      const [org] = await tx<
        { type: string }[]
      >`select type from callingagex.organizations where id = ${id} for update`;
      if (!org) throw new AppError('not_found', 'Organization not found');
      if (org.type === 'reseller_client')
        throw new AppError('conflict', 'A reseller’s client cannot become a reseller.');
      if (!body.reseller) {
        const [c] = await tx<
          { n: number }[]
        >`select count(*)::int as n from callingagex.organizations where parent_org_id = ${id}`;
        if (c!.n > 0) throw new AppError('conflict', 'This reseller still has clients.');
      }
      const type = body.reseller ? 'reseller' : 'direct';
      await tx`update callingagex.organizations set type = ${type}::callingagex.org_type where id = ${id}`;
      await writeAudit(tx, request, {
        actorType: 'staff',
        actorUserId: staff.auth.userId,
        orgId: id,
        action: 'org.reseller_changed',
        targetType: 'organization',
        targetId: id,
        reason: body.reason,
        before: { type: org.type },
        after: { type },
      });
      return { type };
    });
  });

  /** Staff confirm a custom domain after adding it in Cloudflare for SaaS (and nginx), or reject it. */
  app.patch<{ Params: { id: string } }>('/admin/resellers/:id/domain', async (request) => {
    const staff = staffOf(request, 'orgs.entitlements');
    const id = parseId(request.params.id, 'Organization');
    const body = z
      .object({
        status: z.enum(['active', 'failed', 'pending']),
        note: z.string().trim().max(300).optional(),
      })
      .strict()
      .parse(request.body ?? {});
    return withService(sql, async (tx) => {
      const [row] = await tx<{ custom_domain: string }[]>`
        update callingagex.org_branding set domain_status = ${body.status}, domain_note = ${body.note ?? null},
               domain_checked_at = now()
        where org_id = ${id} and custom_domain is not null returning custom_domain`;
      if (!row) throw new AppError('not_found', 'No custom domain requested');
      await writeAudit(tx, request, {
        actorType: 'staff',
        actorUserId: staff.auth.userId,
        orgId: id,
        action: 'reseller.domain_reviewed',
        targetType: 'organization',
        targetId: id,
        after: { domain: row.custom_domain, status: body.status, note: body.note ?? null },
      });
      return { domain_status: body.status };
    });
  });
}
