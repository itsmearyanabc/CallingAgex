import { withService } from '@agex/db';
import { COMPLIANCE_TEXT_VERSION } from '@agex/shared';
import { OPENAPI } from '@agex/shared/openapi';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { webhookUrlProblem } from './routes/developers';
import { startHarness, type Harness, type TestUser } from './test/harness';

const I = '/api/internal';
const V1 = '/api/v1';
const aal2 = { aal: 'aal2' as const };

let h: Harness;
let owner: TestUser;
let member: TestUser;
let admin2: TestUser;
let staff: TestUser;
let orgId: string;
let agentId: string;
let readKey: string;
let writeKey: string;

// ------------------------------------------------------------------------------ contract helper
type Schema = Record<string, unknown>;
const schemas = OPENAPI.components.schemas as unknown as Record<string, Schema>;

function resolve(schema: Schema): Schema {
  const r = schema.$ref as string | undefined;
  return r ? resolve(schemas[r.split('/').pop()!]!) : schema;
}

/** Fails if a response has fields the spec doesn't document, or misses required ones. */
function conforms(value: unknown, schema: Schema, path = '$'): string[] {
  const s = resolve(schema);
  if (s.allOf) {
    const merged = { properties: {}, required: [] as string[] } as {
      properties: Record<string, Schema>;
      required: string[];
    };
    for (const part of s.allOf as Schema[]) {
      const p = resolve(part);
      Object.assign(merged.properties, p.properties ?? {});
      merged.required.push(...((p.required as string[]) ?? []));
    }
    return conforms(value, { type: 'object', ...merged }, path);
  }
  if (value === null) return [];
  if (s.type === 'array' || (Array.isArray(s.type) && s.type.includes('array'))) {
    return Array.isArray(value)
      ? value.flatMap((v, i) => conforms(v, (s.items as Schema) ?? {}, `${path}[${i}]`))
      : [`${path}: expected array`];
  }
  if (s.properties && typeof value === 'object') {
    const props = s.properties as Record<string, Schema>;
    const obj = value as Record<string, unknown>;
    const problems: string[] = [];
    for (const key of (s.required as string[]) ?? []) {
      if (!(key in obj)) problems.push(`${path}.${key}: missing`);
    }
    for (const [key, v] of Object.entries(obj)) {
      if (!props[key]) problems.push(`${path}.${key}: not in the spec`);
      else problems.push(...conforms(v, props[key]!, `${path}.${key}`));
    }
    return problems;
  }
  return [];
}

const responseSchema = (path: string, method: string, status: string): Schema => {
  const op = (OPENAPI.paths as unknown as Record<string, Record<string, Schema>>)[path]![method]!;
  const res = (op.responses as Record<string, Schema>)[status]!;
  return (res.content as Record<string, { schema: Schema }>)['application/json']!.schema;
};

const PROVIDER_PATTERN = /humanawaaz|external_agent|provider/i;

async function v1(
  method: 'GET' | 'POST',
  url: string,
  key: string | null,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const res = await h.app.inject({
    method,
    url: `${V1}${url}`,
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers },
    ...(body === undefined ? {} : { payload: body as object }),
  });
  return { status: res.statusCode, body: res.json(), headers: res.headers, raw: res.body };
}

beforeAll(async () => {
  h = await startHarness();
  owner = h.authAdmin.add('owner@api.test');
  member = h.authAdmin.add('member@api.test');
  admin2 = h.authAdmin.add('admin2@api.test');
  staff = h.authAdmin.add('admin@armedias.test');
  orgId = (await h.call('POST', `${I}/orgs`, owner, { name: 'API Co' })).body.organization.id;
  for (const [u, role] of [
    [member, 'member'],
    [admin2, 'admin'],
  ] as const) {
    const invite = await h.call('POST', `${I}/orgs/${orgId}/invitations`, owner, {
      email: u.email,
      role,
    });
    await h.call('POST', `${I}/invitations/accept`, u, {
      token: invite.body.invite_url.split('/').pop(),
    });
  }
  await withService(h.db.app, async (tx) => {
    await tx`insert into callingagex.platform_staff (user_id, role) values (${staff.id}, 'admin')`;
    await tx`insert into callingagex.profiles (id, email) values (${staff.id}, ${staff.email}) on conflict do nothing`;
    const [a] = await tx<{ id: string }[]>`
      insert into callingagex.agents (org_id, display_name, created_by) values (${orgId}, 'Asha', ${owner.id}) returning id`;
    agentId = a!.id;
    const [v] = await tx<{ id: string }[]>`
      insert into callingagex.agent_versions (agent_id, org_id, version_no, config, status, created_by)
      values (${agentId}, ${orgId}, 1, '{"language":"hinglish","voice_gender":"female"}'::jsonb, 'live', ${owner.id}) returning id`;
    await tx`update callingagex.agents set live_version_id = ${v!.id} where id = ${agentId}`;
    await tx`select callingagex.refresh_agent_status(${agentId})`;
    await tx`insert into callingagex.provider_agents (provider_account_id, external_agent_id, org_id, agent_id, state, verified_at, linked_at)
             select id, 'ext-secret-123', ${orgId}, ${agentId}, 'live', now(), now() from callingagex.provider_accounts where provider_code = 'humanawaaz'`;
    await tx`select callingagex.credit_minutes(${orgId}, 'grant', 500, 500, null, 'api-test-grant',
             'grant_credit', 'staff', ${staff.id}, 'test')`;
  });
}, 120_000);

afterAll(async () => {
  await h?.close();
});

describe('API keys', () => {
  it('need API access to be switched on (staff), and only admins create them', async () => {
    const blocked = await h.call('POST', `${I}/orgs/${orgId}/api-keys`, owner, {
      name: 'CRM',
      scopes: ['read'],
    });
    expect(blocked.status).toBe(403);
    const toggled = await h.call(
      'PUT',
      `${I}/admin/orgs/${orgId}/entitlements`,
      staff,
      { api_access: true, reason: 'Pilot customer' },
      aal2,
    );
    expect(toggled.body).toEqual({ api_access: true, manual_api_access: true });
    expect(
      (await h.call('POST', `${I}/orgs/${orgId}/api-keys`, member, { name: 'X', scopes: ['read'] }))
        .status,
    ).toBe(403);

    const read = await h.call('POST', `${I}/orgs/${orgId}/api-keys`, owner, {
      name: 'Reporting',
      scopes: ['read'],
    });
    expect(read.status).toBe(201);
    readKey = read.body.key;
    expect(readKey).toMatch(/^cak_live_/);
    const write = await h.call('POST', `${I}/orgs/${orgId}/api-keys`, admin2, {
      name: 'CRM sync',
      scopes: ['read', 'campaigns:write'],
    });
    writeKey = write.body.key;

    // The full key is never shown again, and only its hash is stored.
    const list = await h.call('GET', `${I}/orgs/${orgId}/developers`, owner);
    expect(list.body.api_access).toBe(true);
    expect(JSON.stringify(list.body)).not.toContain(readKey);
    const stored = await withService(
      h.db.app,
      (tx) => tx`select key_hash from callingagex.api_keys`,
    );
    expect(JSON.stringify(stored)).not.toContain(readKey);
  });

  it('missing, wrong or malformed keys are rejected with the standard error body', async () => {
    const none = await v1('GET', '/balance', null);
    expect(none.status).toBe(401);
    expect(conforms(none.body, { $ref: '#/components/schemas/Error' })).toEqual([]);
    expect((await v1('GET', '/balance', 'cak_live_' + 'x'.repeat(32))).status).toBe(401);
    expect((await v1('GET', '/balance', 'not-a-key')).status).toBe(401);
  });
});

describe('v1 read endpoints', () => {
  it('balance, agents and compliance match the published contract', async () => {
    const balance = await v1('GET', '/balance', readKey);
    expect(balance.body).toEqual({ available_minutes: 500, held_minutes: 0, deficit_minutes: 0 });
    expect(conforms(balance.body, responseSchema('/balance', 'get', '200'))).toEqual([]);
    expect(balance.headers['x-ratelimit-limit']).toBe('120');

    const agents = await v1('GET', '/agents', readKey);
    expect(agents.body.data).toEqual([
      expect.objectContaining({
        id: agentId,
        name: 'Asha',
        status: 'live',
        language: 'hinglish',
        voice: 'female',
      }),
    ]);
    expect(conforms(agents.body, responseSchema('/agents', 'get', '200'))).toEqual([]);
    expect(agents.raw).not.toMatch(PROVIDER_PATTERN);
    expect(agents.raw).not.toContain('ext-secret-123');

    const compliance = await v1('GET', '/compliance', readKey);
    expect(compliance.body.version).toBe(COMPLIANCE_TEXT_VERSION);
  });

  it('a read-only key cannot start campaigns', async () => {
    const res = await v1('POST', '/campaigns', readKey, {
      name: 'Nope',
      agent_id: agentId,
      purpose: 'service',
      contacts: [{ phone: '9876500000' }],
      consent: { confirmed: true, version: COMPLIANCE_TEXT_VERSION },
    });
    expect(res.status).toBe(403);
  });
});

describe('v1 campaigns', () => {
  let campaignId: string;
  const create = (key: string, idem?: string) =>
    v1(
      'POST',
      '/campaigns',
      key,
      {
        name: 'Renewals November',
        agent_id: agentId,
        purpose: 'service',
        contacts: [
          { phone: '98765 11111', name: 'Ravi' },
          { phone: '+919876522222' },
          { phone: '9876511111' },
        ],
        window_start: '09:00',
        window_end: '21:00',
        days_of_week: [0, 1, 2, 3, 4, 5, 6],
        consent: { confirmed: true, version: COMPLIANCE_TEXT_VERSION },
      },
      idem ? { 'idempotency-key': idem } : {},
    );

  it('launching requires the consent confirmation', async () => {
    const res = await v1('POST', '/campaigns', writeKey, {
      name: 'No consent',
      agent_id: agentId,
      purpose: 'service',
      contacts: [{ phone: '9876500001' }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('GET /v1/compliance');
  });

  it('creates and launches a campaign from phone numbers (deduplicated); idempotent retries replay', async () => {
    const first = await create(writeKey, 'renewals-nov-1');
    expect(first.status).toBe(201);
    expect(conforms(first.body, responseSchema('/campaigns', 'post', '201'))).toEqual([]);
    expect(first.body).toMatchObject({ status: 'running', progress: { total: 2 } });
    expect(first.raw).not.toMatch(PROVIDER_PATTERN);
    campaignId = first.body.id;

    const replay = await create(writeKey, 'renewals-nov-1');
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body.id).toBe(campaignId);
    const count = await withService(
      h.db.app,
      (tx) => tx`select count(*)::int as n from callingagex.campaigns`,
    );
    expect(count[0]!.n).toBe(1);

    const misuse = await v1(
      'POST',
      '/campaigns',
      writeKey,
      {
        name: 'Different',
        agent_id: agentId,
        purpose: 'service',
        contacts: [{ phone: '9876500002' }],
        launch: false,
      },
      { 'idempotency-key': 'renewals-nov-1' },
    );
    expect(misuse.status).toBe(409);
  });

  it('actions are audited as the key owner, with the key id', async () => {
    const [row] = await withService(
      h.db.app,
      (tx) =>
        tx`select actor_user_id, after from callingagex.audit_logs where action = 'campaign.launched'`,
    );
    expect(row!.actor_user_id).toBe(admin2.id);
    expect(row!.after).toHaveProperty('api_key_id');
  });

  it('get, list, pause, resume and stop', async () => {
    const got = await v1('GET', `/campaigns/${campaignId}`, readKey);
    expect(conforms(got.body, responseSchema('/campaigns/{campaign_id}', 'get', '200'))).toEqual(
      [],
    );
    const list = await v1('GET', '/campaigns?status=running', readKey);
    expect(list.body.data.map((c: { id: string }) => c.id)).toEqual([campaignId]);
    expect(conforms(list.body, responseSchema('/campaigns', 'get', '200'))).toEqual([]);
    expect((await v1('POST', `/campaigns/${campaignId}/pause`, writeKey)).body.status).toBe(
      'paused',
    );
    expect((await v1('POST', `/campaigns/${campaignId}/resume`, writeKey)).body.status).toBe(
      'running',
    );
    const stopped = await v1('POST', `/campaigns/${campaignId}/stop`, writeKey);
    expect(stopped.body.status).toBe('stopped');
    expect((await v1('POST', `/campaigns/${campaignId}/stop`, writeKey)).status).toBe(409);
  });

  it('stopping queued a campaign.completed event for subscribed webhooks only', async () => {
    const res = await h.call('POST', `${I}/orgs/${orgId}/webhooks`, owner, {
      url: 'http://127.0.0.1:9/hook',
      events: ['campaign.completed'],
    });
    expect(res.status).toBe(201);
    expect(res.body.secret).toMatch(/^whsec_/);
    const hookId = res.body.webhook.id;
    // A new campaign stopped after the webhook exists produces an event.
    const second = await create(writeKey);
    await v1('POST', `/campaigns/${second.body.id}/stop`, writeKey);
    const deliveries = await h.call(
      'GET',
      `${I}/orgs/${orgId}/webhooks/${hookId}/deliveries`,
      owner,
    );
    expect(deliveries.body.deliveries.map((d: { event_type: string }) => d.event_type)).toEqual([
      'campaign.completed',
    ]);
    expect(deliveries.body.deliveries[0].payload.data).toMatchObject({
      campaign_id: second.body.id,
      status: 'stopped',
    });
    expect((await h.call('POST', `${I}/orgs/${orgId}/webhooks/${hookId}/test`, owner)).status).toBe(
      200,
    );
    // The secret is never returned again.
    const dev = await h.call('GET', `${I}/orgs/${orgId}/developers`, owner);
    expect(JSON.stringify(dev.body)).not.toContain('whsec_');
  });
});

describe('v1 calls', () => {
  it('lists calls with a cursor and hides transcripts by setting; no provider data', async () => {
    await withService(h.db.app, async (tx) => {
      for (const n of [1, 2, 3]) {
        await tx`
          insert into callingagex.calls (org_id, provider_account_id, provider_agent_id, agent_id, provider_call_id, origin,
            to_number, status, duration_seconds, billed_minutes, billing_state, provider_created_at, transcript, transcript_state)
          select ${orgId}, provider_account_id, id, ${agentId}, ${'pc-' + n}, 'orphan', '+91987650000' || ${n},
                 'answered', 60, 1, 'settled', now() - make_interval(mins => ${n}), 'Agent: hi', 'available'
          from callingagex.provider_agents where agent_id = ${agentId}`;
      }
    });
    const page1 = await v1('GET', '/calls?limit=2', readKey);
    expect(page1.body.data).toHaveLength(2);
    expect(conforms(page1.body, responseSchema('/calls', 'get', '200'))).toEqual([]);
    const page2 = await v1('GET', `/calls?limit=2&cursor=${page1.body.next_cursor}`, readKey);
    expect(page2.body.data).toHaveLength(1);
    expect(page2.body.next_cursor).toBeNull();
    expect(page1.raw + page2.raw).not.toMatch(/pc-\d|provider/);

    const detail = await v1('GET', `/calls/${page1.body.data[0].id}`, readKey);
    expect(conforms(detail.body, responseSchema('/calls/{call_id}', 'get', '200'))).toEqual([]);
    expect(detail.body.transcript).toEqual({ state: 'available', text: 'Agent: hi' });
    await withService(
      h.db.app,
      (tx) =>
        tx`update callingagex.org_settings set transcript_min_role = 'owner' where org_id = ${orgId}`,
    );
    // readKey belongs to the owner: still allowed. writeKey belongs to an admin: hidden.
    expect(
      (await v1('GET', `/calls/${page1.body.data[0].id}`, writeKey)).body.transcript.text,
    ).toBeNull();
  });
});

describe('key lifecycle', () => {
  it('revoked keys stop working; keys of people who lost admin rights stop working', async () => {
    const dev = await h.call('GET', `${I}/orgs/${orgId}/developers`, owner);
    const readId = dev.body.keys.find((k: { name: string }) => k.name === 'Reporting').id;
    await h.call('POST', `${I}/orgs/${orgId}/api-keys/${readId}/revoke`, owner);
    expect((await v1('GET', '/balance', readKey)).status).toBe(401);

    expect((await v1('GET', '/balance', writeKey)).status).toBe(200);
    await withService(
      h.db.app,
      (tx) => tx`update callingagex.org_members set role = 'member' where user_id = ${admin2.id}`,
    );
    const res = await v1('GET', '/balance', writeKey);
    expect(res.status).toBe(401);
    expect(res.body.error.message).toContain('no longer has access');
  });

  it('webhook URLs must be public https addresses in production', () => {
    expect(webhookUrlProblem('http://example.com/hook')).toMatch(/https/);
    expect(webhookUrlProblem('https://localhost/hook')).toMatch(/public/);
    expect(webhookUrlProblem('https://10.0.0.1/hook')).toMatch(/public/);
    expect(webhookUrlProblem('https://user:pw@example.com/hook')).toMatch(/password/);
    expect(webhookUrlProblem('https://example.com/hooks/agex')).toBeNull();
  });

  it('the OpenAPI document is public and never names the provider', async () => {
    const res = await v1('GET', '/openapi.json', null);
    expect(res.status).toBe(200);
    expect(res.body.info.title).toBe('Calling Agex API');
    expect(res.raw).not.toMatch(/humanawaaz/i);
  });
});
