import { withService } from '@agex/db';
import { AppError } from '@agex/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../auth/hooks';
import { generateApiKey, generateWebhookSecret } from '../lib/api-keys';
import { writeAudit } from '../lib/audit';
import { parseId } from '../lib/request';
import type { Services } from '../services';
import { orgWrite } from './agents';
import { inOrg } from './orgs';

export const WEBHOOK_EVENTS = ['call.completed', 'campaign.completed', 'balance.low'] as const;

/**
 * Rejects URLs that obviously point inside our network. The worker re-checks the resolved
 * IP address before every delivery (DNS can change).
 */
export function webhookUrlProblem(raw: string, allowInsecure = false): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'Enter a full URL, e.g. https://example.com/webhooks/calling-agex';
  }
  if (url.protocol !== 'https:' && !(allowInsecure && url.protocol === 'http:')) {
    return 'Webhook URLs must use https://';
  }
  if (url.username || url.password) return 'Remove the user name and password from the URL.';
  const host = url.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.internal') ||
    host.endsWith('.local') ||
    /^(127|10|0)\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2[0-9]|3[01])\./.test(host) ||
    /^169\.254\./.test(host) ||
    host.startsWith('[')
  ) {
    return allowInsecure ? null : 'Use a public address for webhooks.';
  }
  return null;
}

const keySchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    scopes: z
      .array(z.enum(['read', 'campaigns:write']))
      .min(1)
      .max(2),
    expires_in_days: z.number().int().min(1).max(730).optional(),
  })
  .strict();

const webhookSchema = z
  .object({
    url: z.string().trim().max(500),
    description: z.string().trim().max(200).optional(),
    events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(WEBHOOK_EVENTS.length),
  })
  .strict();

export const developerRoutes: FastifyPluginAsync<{ services: Services }> = async (
  app,
  { services },
) => {
  const { sql } = services;
  const allowInsecureWebhooks = services.allowInsecureWebhooks === true;
  app.addHook('preHandler', authenticate(services.verifyToken));

  const checkUrl = (url: string) => {
    const problem = webhookUrlProblem(url, allowInsecureWebhooks);
    if (problem) throw new AppError('validation_failed', problem);
  };

  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/developers', async (request) => {
    const ctx = await inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'developers.manage' },
      async (_tx, c) => c,
    );
    return withService(sql, async (tx) => {
      const [access] = await tx<{ enabled: boolean }[]>`
        select callingagex.org_api_access(${ctx.orgId}) as enabled`;
      const keys = await tx`
        select k.id, k.name, k.prefix, k.scopes, k.created_at, k.last_used_at, k.expires_at, k.revoked_at,
               p.email as created_by_email
        from callingagex.api_keys k left join callingagex.profiles p on p.id = k.created_by
        where k.org_id = ${ctx.orgId} order by k.revoked_at nulls first, k.created_at desc`;
      const webhooks = await tx`
        select e.id, e.url, e.description, e.events, e.is_active, e.created_at,
               (select count(*)::int from callingagex.webhook_deliveries d
                 where d.endpoint_id = e.id and d.status = 'failed' and d.created_at > now() - interval '7 days') as failed_7d,
               (select max(d.delivered_at) from callingagex.webhook_deliveries d where d.endpoint_id = e.id) as last_delivered_at
        from callingagex.webhook_endpoints e
        where e.org_id = ${ctx.orgId} and e.deleted_at is null order by e.created_at`;
      return { api_access: access!.enabled, keys, webhooks, events: WEBHOOK_EVENTS };
    });
  });

  // ------------------------------------------------------------------------------ API keys
  app.post<{ Params: { orgId: string } }>('/orgs/:orgId/api-keys', async (request, reply) => {
    const body = keySchema.parse(request.body ?? {});
    const result = await orgWrite(
      services,
      request,
      request.params.orgId,
      'developers.manage',
      async (tx, ctx) => {
        const [access] = await tx<{ enabled: boolean }[]>`
          select callingagex.org_api_access(${ctx.orgId}) as enabled`;
        if (!access!.enabled) {
          throw new AppError(
            'forbidden',
            'API access is not enabled for your account yet. Contact support to turn it on.',
          );
        }
        const [active] = await tx<{ n: number }[]>`
          select count(*)::int as n from callingagex.api_keys where org_id = ${ctx.orgId} and revoked_at is null`;
        if (active!.n >= 10)
          throw new AppError('conflict', 'You can have up to 10 active API keys.');
        const generated = generateApiKey();
        const [row] = await tx`
          insert into callingagex.api_keys (org_id, name, prefix, key_hash, scopes, created_by, expires_at)
          values (${ctx.orgId}, ${body.name}, ${generated.prefix}, ${generated.hash},
                  ${tx.array([...new Set(body.scopes)])}::text[], ${ctx.auth.userId},
                  ${body.expires_in_days ? tx`now() + make_interval(days => ${body.expires_in_days})` : null})
          returning id, name, prefix, scopes, created_at, expires_at`;
        await writeAudit(tx, request, {
          actorType: 'customer',
          actorUserId: ctx.auth.userId,
          orgId: ctx.orgId,
          action: 'api_key.created',
          targetType: 'api_key',
          targetId: row!.id,
          after: { name: body.name, scopes: body.scopes, prefix: generated.prefix },
        });
        return { api_key: row, key: generated.key };
      },
    );
    return reply.status(201).send(result);
  });

  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/api-keys/:id/revoke',
    async (request) => {
      const id = parseId(request.params.id, 'API key');
      return orgWrite(
        services,
        request,
        request.params.orgId,
        'developers.manage',
        async (tx, ctx) => {
          const [row] = await tx`
          update callingagex.api_keys set revoked_at = now(), revoked_by = ${ctx.auth.userId}
          where id = ${id} and org_id = ${ctx.orgId} and revoked_at is null returning id, prefix`;
          if (!row) throw new AppError('not_found', 'API key not found or already revoked');
          await writeAudit(tx, request, {
            actorType: 'customer',
            actorUserId: ctx.auth.userId,
            orgId: ctx.orgId,
            action: 'api_key.revoked',
            targetType: 'api_key',
            targetId: id,
            before: { prefix: row.prefix },
          });
          return { revoked: true };
        },
      );
    },
  );

  // ------------------------------------------------------------------------------ webhooks
  app.post<{ Params: { orgId: string } }>('/orgs/:orgId/webhooks', async (request, reply) => {
    const body = webhookSchema.parse(request.body ?? {});
    checkUrl(body.url);
    const result = await orgWrite(
      services,
      request,
      request.params.orgId,
      'developers.manage',
      async (tx, ctx) => {
        const [existing] = await tx<{ n: number }[]>`
          select count(*)::int as n from callingagex.webhook_endpoints where org_id = ${ctx.orgId} and deleted_at is null`;
        if (existing!.n >= 5)
          throw new AppError('conflict', 'You can have up to 5 webhook endpoints.');
        const secret = generateWebhookSecret();
        const [row] = await tx`
          insert into callingagex.webhook_endpoints (org_id, url, description, secret, events, created_by)
          values (${ctx.orgId}, ${body.url}, ${body.description ?? null}, ${secret},
                  ${tx.array([...new Set(body.events)])}::text[], ${ctx.auth.userId})
          returning id, url, description, events, is_active, created_at`;
        await writeAudit(tx, request, {
          actorType: 'customer',
          actorUserId: ctx.auth.userId,
          orgId: ctx.orgId,
          action: 'webhook.created',
          targetType: 'webhook_endpoint',
          targetId: row!.id,
          after: { url: body.url, events: body.events },
        });
        return { webhook: row, secret };
      },
    );
    return reply.status(201).send(result);
  });

  app.patch<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/webhooks/:id',
    async (request) => {
      const id = parseId(request.params.id, 'Webhook');
      const body = webhookSchema
        .partial()
        .extend({ is_active: z.boolean().optional() })
        .strict()
        .parse(request.body ?? {});
      if (body.url) checkUrl(body.url);
      return orgWrite(
        services,
        request,
        request.params.orgId,
        'developers.manage',
        async (tx, ctx) => {
          const [before] = await tx`
          select url, events, is_active, description from callingagex.webhook_endpoints
          where id = ${id} and org_id = ${ctx.orgId} and deleted_at is null for update`;
          if (!before) throw new AppError('not_found', 'Webhook not found');
          const [row] = await tx`
          update callingagex.webhook_endpoints set
            url = ${body.url ?? tx`url`},
            description = ${body.description === undefined ? tx`description` : body.description},
            events = ${body.events ? tx`${tx.array([...new Set(body.events)])}::text[]` : tx`events`},
            is_active = ${body.is_active ?? tx`is_active`}
          where id = ${id} returning id, url, description, events, is_active, created_at`;
          await writeAudit(tx, request, {
            actorType: 'customer',
            actorUserId: ctx.auth.userId,
            orgId: ctx.orgId,
            action: 'webhook.updated',
            targetType: 'webhook_endpoint',
            targetId: id,
            before,
            after: { url: row!.url, events: row!.events, is_active: row!.is_active },
          });
          return { webhook: row };
        },
      );
    },
  );

  app.delete<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/webhooks/:id',
    async (request) => {
      const id = parseId(request.params.id, 'Webhook');
      return orgWrite(
        services,
        request,
        request.params.orgId,
        'developers.manage',
        async (tx, ctx) => {
          const [row] = await tx`
          update callingagex.webhook_endpoints set deleted_at = now(), is_active = false
          where id = ${id} and org_id = ${ctx.orgId} and deleted_at is null returning url`;
          if (!row) throw new AppError('not_found', 'Webhook not found');
          // Pending retries for a deleted endpoint are abandoned.
          await tx`update callingagex.webhook_deliveries set status = 'failed', last_error = 'Endpoint deleted'
                   where endpoint_id = ${id} and status = 'pending'`;
          await writeAudit(tx, request, {
            actorType: 'customer',
            actorUserId: ctx.auth.userId,
            orgId: ctx.orgId,
            action: 'webhook.deleted',
            targetType: 'webhook_endpoint',
            targetId: id,
            before: { url: row.url },
          });
          return { deleted: true };
        },
      );
    },
  );

  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/webhooks/:id/rotate-secret',
    async (request) => {
      const id = parseId(request.params.id, 'Webhook');
      return orgWrite(
        services,
        request,
        request.params.orgId,
        'developers.manage',
        async (tx, ctx) => {
          const secret = generateWebhookSecret();
          const [row] = await tx`
          update callingagex.webhook_endpoints set secret = ${secret}
          where id = ${id} and org_id = ${ctx.orgId} and deleted_at is null returning id`;
          if (!row) throw new AppError('not_found', 'Webhook not found');
          await writeAudit(tx, request, {
            actorType: 'customer',
            actorUserId: ctx.auth.userId,
            orgId: ctx.orgId,
            action: 'webhook.secret_rotated',
            targetType: 'webhook_endpoint',
            targetId: id,
          });
          return { secret };
        },
      );
    },
  );

  /** Sends a `ping` event to one endpoint, to check it is reachable and verifies signatures. */
  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/webhooks/:id/test',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request) => {
      const id = parseId(request.params.id, 'Webhook');
      return orgWrite(
        services,
        request,
        request.params.orgId,
        'developers.manage',
        async (tx, ctx) => {
          const [row] = await tx<{ n: number }[]>`
          select callingagex.emit_webhook(${ctx.orgId}, 'ping',
            ${tx.json({ message: 'Test event' })}, ${id}) as n`;
          if (!row || row.n === 0) {
            throw new AppError('conflict', 'This webhook is switched off or was deleted.');
          }
          return { queued: true };
        },
      );
    },
  );

  app.get<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/webhooks/:id/deliveries',
    async (request) => {
      const id = parseId(request.params.id, 'Webhook');
      const ctx = await inOrg(
        services,
        request,
        request.params.orgId,
        { permission: 'developers.manage' },
        async (_tx, c) => c,
      );
      return withService(sql, async (tx) => ({
        deliveries: await tx`
          select d.id, d.event_id, d.event_type, d.status, d.attempts, d.last_status, d.last_error,
                 d.next_attempt_at, d.created_at, d.delivered_at, d.payload
          from callingagex.webhook_deliveries d
          join callingagex.webhook_endpoints e on e.id = d.endpoint_id
          where d.endpoint_id = ${id} and e.org_id = ${ctx.orgId}
          order by d.created_at desc limit 50`,
      }));
    },
  );

  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/webhook-deliveries/:id/retry',
    async (request) => {
      const id = parseId(request.params.id, 'Delivery');
      return orgWrite(
        services,
        request,
        request.params.orgId,
        'developers.manage',
        async (tx, ctx) => {
          const [row] = await tx`
          update callingagex.webhook_deliveries d set status = 'pending', next_attempt_at = now(), attempts = 0
          from callingagex.webhook_endpoints e
          where d.id = ${id} and e.id = d.endpoint_id and e.org_id = ${ctx.orgId}
            and e.deleted_at is null and d.status = 'failed'
          returning d.id`;
          if (!row) throw new AppError('not_found', 'Only failed deliveries can be retried.');
          return { queued: true };
        },
      );
    },
  );
};
