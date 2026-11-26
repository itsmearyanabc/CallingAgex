import { createHash } from 'node:crypto';
import { withService, type Tx } from '@agex/db';
import {
  AppError,
  atLeast,
  CAMPAIGN_PURPOSES,
  COMPLIANCE_TEXT,
  COMPLIANCE_TEXT_VERSION,
  normalizeIndianPhone,
  type OrgRole,
} from '@agex/shared';
import { OPENAPI } from '@agex/shared/openapi';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { hashApiKey, looksLikeApiKey } from '../lib/api-keys';
import { clientIp, decodeCursor, encodeCursor, parseId } from '../lib/request';
import {
  campaignProgress,
  controlCampaign,
  createCampaign,
  launchCampaign,
  type ActorContext,
} from '../routes/campaigns';
import type { Services } from '../services';

export type ApiScope = 'read' | 'campaigns:write';

interface ApiKeyContext {
  id: string;
  orgId: string;
  scopes: ApiScope[];
  actor: ActorContext;
}

declare module 'fastify' {
  interface FastifyRequest {
    apiKey?: ApiKeyContext;
  }
}

function keyOf(request: FastifyRequest): ApiKeyContext {
  if (!request.apiKey) throw new AppError('unauthenticated', 'Missing API key.');
  return request.apiKey;
}

function requireScope(request: FastifyRequest, scope: ApiScope): ApiKeyContext {
  const key = keyOf(request);
  if (!key.scopes.includes(scope)) {
    throw new AppError('forbidden', `This API key does not have the "${scope}" scope.`);
  }
  return key;
}

const iso = z.string().datetime({ offset: true });
const time = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'Use HH:MM (24-hour)');

// ------------------------------------------------------------------------------ response shapes
// Every v1 response is built here from our own columns only, so provider data can never leak.

const CAMPAIGN_FIELDS = (tx: Tx) => tx`
  c.id, c.name, c.status, c.blocked_reason, c.purpose, c.agent_id, c.schedule_start_at,
  to_char(c.window_start, 'HH24:MI') as window_start, to_char(c.window_end, 'HH24:MI') as window_end,
  c.days_of_week, c.started_at, c.completed_at, c.stop_reason, c.created_at`;

async function campaignView(tx: Tx, orgId: string, id: string) {
  const [c] = await tx`
    select ${CAMPAIGN_FIELDS(tx)} from callingagex.campaigns c where c.id = ${id} and c.org_id = ${orgId}`;
  if (!c) throw new AppError('not_found', 'Campaign not found');
  const p = await campaignProgress(tx, id);
  return {
    ...c,
    progress: {
      total: p.total,
      done: p.done,
      calls: p.calls,
      answered: p.answered,
      billed_minutes: p.minutes_used,
      by_status: p.counts,
    },
  };
}

const CALL_FIELDS = (tx: Tx) => tx`
  c.id, c.campaign_id, c.agent_id, c.to_number as "to", c.status, c.duration_seconds,
  c.billed_minutes, c.provider_created_at as started_at, c.summary`;

/** Idempotent POSTs: the same Idempotency-Key replays the first response for 24 hours. */
async function idempotent(
  services: Services,
  request: FastifyRequest,
  reply: FastifyReply,
  run: () => Promise<{ status: number; body: unknown }>,
) {
  const key = keyOf(request);
  const header = request.headers['idempotency-key'];
  const idem = typeof header === 'string' ? header.trim() : '';
  if (!idem) {
    const result = await run();
    return reply.status(result.status).send(result.body);
  }
  if (idem.length > 200) throw new AppError('validation_failed', 'Idempotency-Key is too long.');
  const fingerprint = createHash('sha256')
    .update(
      `${request.method} ${request.routeOptions.url} ${JSON.stringify(request.params)} ${JSON.stringify(request.body ?? null)}`,
    )
    .digest('hex');
  const [previous] = await withService(
    services.sql,
    (tx) => tx<{ request_hash: string; status_code: number; response: unknown }[]>`
      select request_hash, status_code, response from callingagex.api_idempotency
      where api_key_id = ${key.id} and idem_key = ${idem} and created_at > now() - interval '24 hours'`,
  );
  if (previous) {
    if (previous.request_hash !== fingerprint) {
      throw new AppError(
        'conflict',
        'This Idempotency-Key was already used with a different request.',
      );
    }
    reply.header('idempotent-replayed', 'true');
    return reply.status(previous.status_code).send(previous.response);
  }
  const result = await run();
  if (result.status < 500) {
    await withService(
      services.sql,
      (tx) => tx`
        insert into callingagex.api_idempotency (api_key_id, idem_key, request_hash, status_code, response)
        values (${key.id}, ${idem}, ${fingerprint}, ${result.status}, ${tx.json(result.body as never)})
        on conflict (api_key_id, idem_key) do update
          set request_hash = excluded.request_hash, status_code = excluded.status_code,
              response = excluded.response, created_at = now()
          where callingagex.api_idempotency.created_at <= now() - interval '24 hours'`,
    );
  }
  return reply.status(result.status).send(result.body);
}

const createCampaignSchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    agent_id: z.string().uuid(),
    purpose: z.enum(CAMPAIGN_PURPOSES),
    contacts: z
      .array(
        z
          .object({
            phone: z.string().min(5).max(30),
            name: z.string().trim().max(120).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(10_000),
    schedule_start_at: iso.nullable().optional(),
    window_start: time.optional(),
    window_end: time.optional(),
    days_of_week: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
    est_minutes_per_call: z.number().int().min(1).max(10).optional(),
    /** Launch immediately (requires the consent confirmation below). */
    launch: z.boolean().default(true),
    consent: z
      .object({
        confirmed: z.literal(true),
        version: z.literal(COMPLIANCE_TEXT_VERSION),
      })
      .strict()
      .optional(),
  })
  .strict();

export const v1Routes: FastifyPluginAsync<{ services: Services }> = async (app, { services }) => {
  const { sql } = services;

  app.addHook('onSend', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
  });

  /** API-key authentication. The key acts for the person who created it, while they remain an admin. */
  app.addHook('preHandler', async (request) => {
    if (request.routeOptions.url?.endsWith('/openapi.json')) return;
    const header = request.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token)
      throw new AppError('unauthenticated', 'Send your API key as "Authorization: Bearer <key>".');
    if (!looksLikeApiKey(token)) throw new AppError('unauthenticated', 'Invalid API key.');
    const [row] = await withService(
      sql,
      (tx) => tx<
        {
          id: string;
          org_id: string;
          scopes: ApiScope[];
          created_by: string;
          revoked_at: Date | null;
          expires_at: Date | null;
          last_used_at: Date | null;
          org_status: string;
          role: OrgRole | null;
          email: string | null;
          api_access: boolean;
        }[]
      >`
        select k.id, k.org_id, k.scopes, k.created_by, k.revoked_at, k.expires_at, k.last_used_at,
               o.status as org_status, m.role, p.email, callingagex.org_api_access(k.org_id) as api_access
        from callingagex.api_keys k
        join callingagex.organizations o on o.id = k.org_id
        left join callingagex.org_members m on m.org_id = k.org_id and m.user_id = k.created_by
        left join callingagex.profiles p on p.id = k.created_by
        where k.key_hash = ${hashApiKey(token)}`,
    );
    if (!row || row.revoked_at || (row.expires_at && row.expires_at < new Date())) {
      throw new AppError('unauthenticated', 'Invalid API key.');
    }
    if (!row.role || !atLeast(row.role, 'admin')) {
      throw new AppError(
        'unauthenticated',
        'The person who created this API key no longer has access. Create a new key.',
      );
    }
    if (row.org_status === 'closed') throw new AppError('unauthenticated', 'Invalid API key.');
    if (!row.api_access) {
      throw new AppError(
        'forbidden',
        'API access is not enabled for this account. Contact support.',
      );
    }
    const write = request.method !== 'GET';
    if (write && row.org_status !== 'active') {
      throw new AppError('org_suspended', 'This organization is suspended. Contact support.');
    }
    if (!row.last_used_at || Date.now() - row.last_used_at.getTime() > 60_000) {
      await withService(
        sql,
        (tx) =>
          tx`update callingagex.api_keys set last_used_at = now(), last_used_ip = ${clientIp(request)} where id = ${row.id}`,
      );
    }
    request.apiKey = {
      id: row.id,
      orgId: row.org_id,
      scopes: row.scopes,
      actor: {
        auth: {
          userId: row.created_by,
          email: row.email ?? '',
          aal: 'aal2',
        } as ActorContext['auth'],
        orgId: row.org_id,
        role: row.role,
        apiKeyId: row.id,
      },
    };
  });

  // Per-key rate limit (120 requests/minute), reported in the X-RateLimit-* headers.
  const limited = {
    config: {
      rateLimit: {
        max: 120,
        timeWindow: '1 minute',
        keyGenerator: (request: FastifyRequest) => {
          const auth = request.headers.authorization ?? '';
          return auth.startsWith('Bearer cak_')
            ? `key:${auth.slice(7, 23)}`
            : `ip:${clientIp(request)}`;
        },
      },
    },
  };

  // The API description (no key needed): import it into Postman or a code generator.
  app.get('/openapi.json', async () => OPENAPI);

  // ------------------------------------------------------------------------------ account
  app.get('/balance', limited, async (request) => {
    const key = requireScope(request, 'read');
    const [w] = await withService(
      sql,
      (tx) => tx`
        select available_minutes, held_minutes, deficit_minutes
        from callingagex.wallets where org_id = ${key.orgId}`,
    );
    return w ?? { available_minutes: 0, held_minutes: 0, deficit_minutes: 0 };
  });

  app.get('/compliance', limited, async (request) => {
    requireScope(request, 'read');
    return { version: COMPLIANCE_TEXT_VERSION, text: COMPLIANCE_TEXT };
  });

  // ------------------------------------------------------------------------------ agents
  const agentQuery = (tx: Tx, orgId: string, id?: string) => tx`
    select a.id, a.display_name as name, a.status,
           v.config ->> 'language' as language, v.config ->> 'voice_gender' as voice,
           a.created_at, a.updated_at
    from callingagex.agents a
    left join callingagex.agent_versions v on v.id = a.live_version_id
    where a.org_id = ${orgId} and a.archived_at is null ${id ? tx`and a.id = ${id}` : tx``}
    order by a.created_at`;

  app.get('/agents', limited, async (request) => {
    const key = requireScope(request, 'read');
    return { data: await withService(sql, (tx) => agentQuery(tx, key.orgId)) };
  });

  app.get<{ Params: { id: string } }>('/agents/:id', limited, async (request) => {
    const key = requireScope(request, 'read');
    const id = parseId(request.params.id, 'Agent');
    const [agent] = await withService(sql, (tx) => agentQuery(tx, key.orgId, id));
    if (!agent) throw new AppError('not_found', 'Agent not found');
    return agent;
  });

  // ------------------------------------------------------------------------------ calls
  app.get<{
    Querystring: {
      campaign_id?: string;
      status?: string;
      from?: string;
      to?: string;
      limit?: string;
      cursor?: string;
    };
  }>('/calls', limited, async (request) => {
    const key = requireScope(request, 'read');
    const q = request.query;
    const campaignId = q.campaign_id ? parseId(q.campaign_id, 'Campaign') : null;
    const status = z
      .enum(['answered', 'no_answer', 'busy', 'failed'])
      .optional()
      .parse(q.status || undefined);
    const from = iso.optional().parse(q.from || undefined);
    const to = iso.optional().parse(q.to || undefined);
    const limit = z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(50)
      .parse(q.limit || undefined);
    const after = decodeCursor(q.cursor, z.object({ c: z.string(), i: z.string().uuid() }));
    const rows = await withService(
      sql,
      (tx) => tx<{ id: string; started_at: Date }[]>`
        select ${CALL_FIELDS(tx)} from callingagex.calls c
        where c.org_id = ${key.orgId} and c.billing_state <> 'internal'
          ${campaignId ? tx`and c.campaign_id = ${campaignId}` : tx``}
          ${status ? tx`and c.status = ${status}` : tx``}
          ${from ? tx`and c.provider_created_at >= ${from}` : tx``}
          ${to ? tx`and c.provider_created_at < ${to}` : tx``}
          ${after ? tx`and (c.provider_created_at, c.id) < (${after.c}::timestamptz, ${after.i}::uuid)` : tx``}
        order by c.provider_created_at desc, c.id desc limit ${limit + 1}`,
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      data: page,
      next_cursor:
        rows.length > limit && last
          ? encodeCursor({ c: last.started_at.toISOString(), i: last.id })
          : null,
    };
  });

  app.get<{ Params: { id: string } }>('/calls/:id', limited, async (request) => {
    const key = requireScope(request, 'read');
    const id = parseId(request.params.id, 'Call');
    return withService(sql, async (tx) => {
      const [call] = await tx<Record<string, unknown>[]>`
        select ${CALL_FIELDS(tx)}, c.transcript, c.transcript_state from callingagex.calls c
        where c.id = ${id} and c.org_id = ${key.orgId} and c.billing_state <> 'internal'`;
      if (!call) throw new AppError('not_found', 'Call not found');
      const [settings] = await tx<{ min_role: OrgRole }[]>`
        select transcript_min_role as min_role from callingagex.org_settings where org_id = ${key.orgId}`;
      const allowed = atLeast(key.actor.role, settings?.min_role ?? 'member');
      const { transcript, transcript_state, ...rest } = call;
      return {
        ...rest,
        transcript: {
          state: transcript_state === 'none' ? 'not_available' : transcript_state,
          text: allowed && transcript_state === 'available' ? transcript : null,
        },
      };
    });
  });

  // ------------------------------------------------------------------------------ campaigns
  app.get<{ Querystring: { status?: string; limit?: string } }>(
    '/campaigns',
    limited,
    async (request) => {
      const key = requireScope(request, 'read');
      const status = z
        .enum(['draft', 'scheduled', 'running', 'paused', 'completed', 'stopped', 'failed'])
        .optional()
        .parse(request.query.status || undefined);
      const limit = z.coerce
        .number()
        .int()
        .min(1)
        .max(100)
        .default(50)
        .parse(request.query.limit || undefined);
      const data = await withService(
        sql,
        (tx) => tx`
          select ${CAMPAIGN_FIELDS(tx)} from callingagex.campaigns c
          where c.org_id = ${key.orgId} ${status ? tx`and c.status = ${status}` : tx``}
          order by c.created_at desc limit ${limit}`,
      );
      return { data };
    },
  );

  app.get<{ Params: { id: string } }>('/campaigns/:id', limited, async (request) => {
    const key = requireScope(request, 'read');
    const id = parseId(request.params.id, 'Campaign');
    return withService(sql, (tx) => campaignView(tx, key.orgId, id));
  });

  /** Creates contacts + a list from the numbers given, then the campaign; launches it by default. */
  app.post('/campaigns', limited, async (request, reply) =>
    idempotent(services, request, reply, async () => {
      const key = requireScope(request, 'campaigns:write');
      const body = createCampaignSchema.parse(request.body ?? {});
      if (body.launch && !body.consent) {
        throw new AppError(
          'validation_failed',
          `To launch, confirm consent: "consent": {"confirmed": true, "version": "${COMPLIANCE_TEXT_VERSION}"}. Read the statement at GET /v1/compliance.`,
        );
      }
      const invalid: string[] = [];
      const contacts = new Map<string, string | null>();
      for (const c of body.contacts) {
        const phone = normalizeIndianPhone(c.phone);
        if (!phone.ok) invalid.push(c.phone);
        else if (!contacts.has(phone.e164)) contacts.set(phone.e164, c.name || null);
      }
      if (invalid.length) {
        throw new AppError(
          'validation_failed',
          `${invalid.length} phone number(s) are not valid Indian numbers.`,
          {
            invalid: invalid.slice(0, 50),
          },
        );
      }
      const id = await withService(sql, async (tx) => {
        const ctx = key.actor;
        const [list] = await tx<{ id: string }[]>`
          insert into callingagex.contact_lists (org_id, name, description, created_by)
          values (${key.orgId}, ${`API: ${body.name}`.slice(0, 100)}, 'Created through the API', ${ctx.auth.userId})
          returning id`;
        const phones = [...contacts.keys()];
        const names = phones.map((p) => contacts.get(p) ?? null);
        await tx`
          insert into callingagex.contacts (org_id, phone_e164, name, consent_status, consent_source, consent_at)
          select ${key.orgId}, p, n, 'obtained', 'api', now()
          from unnest(${tx.array(phones)}::text[], ${tx.array(names as string[])}::text[]) as t(p, n)
          on conflict (org_id, phone_e164) where deleted_at is null
          do update set name = coalesce(callingagex.contacts.name, excluded.name)`;
        await tx`
          insert into callingagex.contact_list_members (list_id, contact_id, org_id)
          select ${list!.id}, c.id, ${key.orgId} from callingagex.contacts c
          where c.org_id = ${key.orgId} and c.deleted_at is null and c.phone_e164 = any(${tx.array(phones)}::text[])
          on conflict do nothing`;
        const created = await createCampaign(tx, ctx, {
          name: body.name,
          agent_id: body.agent_id,
          list_ids: [list!.id],
          purpose: body.purpose,
          schedule_start_at: body.schedule_start_at,
          window_start: body.window_start,
          window_end: body.window_end,
          days_of_week: body.days_of_week,
          est_minutes_per_call: body.est_minutes_per_call,
        });
        if (body.launch)
          await launchCampaign(
            tx,
            request,
            ctx,
            created.id,
            body.consent!.version,
            Boolean(services.telephony),
          );
        return created.id;
      });
      return { status: 201, body: await withService(sql, (tx) => campaignView(tx, key.orgId, id)) };
    }),
  );

  app.post<{ Params: { id: string } }>('/campaigns/:id/launch', limited, async (request, reply) =>
    idempotent(services, request, reply, async () => {
      const key = requireScope(request, 'campaigns:write');
      const id = parseId(request.params.id, 'Campaign');
      const body = z
        .object({
          consent: z
            .object({ confirmed: z.literal(true), version: z.literal(COMPLIANCE_TEXT_VERSION) })
            .strict(),
        })
        .strict()
        .parse(request.body ?? {});
      await withService(sql, (tx) =>
        launchCampaign(
          tx,
          request,
          key.actor,
          id,
          body.consent.version,
          Boolean(services.telephony),
        ),
      );
      return { status: 200, body: await withService(sql, (tx) => campaignView(tx, key.orgId, id)) };
    }),
  );

  for (const action of ['pause', 'resume', 'stop'] as const) {
    app.post<{ Params: { id: string } }>(
      `/campaigns/:id/${action}`,
      limited,
      async (request, reply) =>
        idempotent(services, request, reply, async () => {
          const key = requireScope(request, 'campaigns:write');
          const id = parseId(request.params.id, 'Campaign');
          await withService(sql, (tx) => controlCampaign(tx, request, key.actor, id, action));
          return {
            status: 200,
            body: await withService(sql, (tx) => campaignView(tx, key.orgId, id)),
          };
        }),
    );
  }
};
