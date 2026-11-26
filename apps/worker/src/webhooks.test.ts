import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startTestDatabase, type TestDatabase } from '@agex/db/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertPublicDestination, deliverWebhooks, MAX_ATTEMPTS, signPayload } from './webhooks';

let db: TestDatabase;
const log = { info: vi.fn(), error: vi.fn() };
let server: Server;
let url: string;
let respondWith = 200;
const received: { headers: Record<string, string | string[] | undefined>; body: string }[] = [];
let orgId: string;
let endpointId: string;
const SECRET = 'whsec_test_secret_value_123456';

beforeAll(async () => {
  db = await startTestDatabase();
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ headers: req.headers, body });
      res.statusCode = respondWith;
      res.end('ok');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
  const [org] = await db.app<{ id: string }[]>`
    insert into callingagex.organizations (name, slug, created_by)
    values ('Hooks', ${'hooks-' + randomUUID().slice(0, 8)}, ${randomUUID()}) returning id`;
  orgId = org!.id;
  const [ep] = await db.app<{ id: string }[]>`
    insert into callingagex.webhook_endpoints (org_id, url, secret, events, created_by)
    values (${orgId}, ${url}, ${SECRET}, array['call.completed', 'campaign.completed']::text[], ${randomUUID()})
    returning id`;
  endpointId = ep!.id;
}, 120_000);

afterAll(async () => {
  server?.close();
  await db?.stop();
});

async function insertCall(billingState: string) {
  const [pa] = await db.app<{ id: string }[]>`
    insert into callingagex.provider_agents (provider_account_id, external_agent_id)
    select id, ${'ext-' + randomUUID().slice(0, 8)} from callingagex.provider_accounts where provider_code = 'humanawaaz' returning id`;
  const [c] = await db.app<{ id: string }[]>`
    insert into callingagex.calls (org_id, provider_account_id, provider_agent_id, provider_call_id, origin, to_number,
      status, duration_seconds, billed_minutes, billing_state, provider_created_at, summary)
    select ${orgId}, provider_account_id, id, ${randomUUID()}, 'orphan', '+919800000000', 'answered', 75, 2,
           ${billingState}, now(), 'Interested'
    from callingagex.provider_agents where id = ${pa!.id} returning id`;
  return c!.id;
}

describe('webhook events', () => {
  it('a call emits call.completed once, when its billing is decided; internal calls never', async () => {
    const callId = await insertCall('pending');
    let rows =
      await db.app`select event_type from callingagex.webhook_deliveries where org_id = ${orgId}`;
    expect(rows).toHaveLength(0);
    await db.app`update callingagex.calls set billing_state = 'review' where id = ${callId}`;
    await db.app`update callingagex.calls set billing_state = 'settled' where id = ${callId}`;
    await insertCall('internal');
    rows = await db.app`
      select event_type, payload from callingagex.webhook_deliveries where org_id = ${orgId}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.event_type).toBe('call.completed');
    expect(rows[0]!.payload.data).toMatchObject({
      call_id: callId,
      to: '+919800000000',
      status: 'answered',
      billed_minutes: 2,
      summary: 'Interested',
    });
    // Only our identifiers: no provider fields in the event.
    expect(JSON.stringify(rows[0]!.payload)).not.toMatch(/provider|external/);
  });

  it('events the endpoint did not subscribe to are not queued', async () => {
    const [n] = await db.app<{ n: number }[]>`
      select callingagex.emit_webhook(${orgId}, 'balance.low', '{}'::jsonb) as n`;
    expect(n!.n).toBe(0);
  });
});

describe('delivery', () => {
  it('signs the body; the receiver can verify it', async () => {
    expect(await deliverWebhooks(db.app, log, { allowPrivate: true })).toBe(1);
    expect(received).toHaveLength(1);
    const { headers, body } = received[0]!;
    expect(headers['callingagex-event']).toBe('call.completed');
    const sig = String(headers['callingagex-signature']);
    const t = Number(/t=(\d+)/.exec(sig)![1]);
    const expected = createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex');
    expect(sig).toBe(`t=${t},v1=${expected}`);
    expect(signPayload(SECRET, body, t)).toBe(sig);
    const [d] =
      await db.app`select status, attempts, last_status from callingagex.webhook_deliveries where org_id = ${orgId}`;
    expect(d).toEqual({ status: 'succeeded', attempts: 1, last_status: 200 });
  });

  it('failures are retried with backoff, then marked failed', async () => {
    respondWith = 500;
    const [queued] = await db.app<{ n: number }[]>`
      select callingagex.emit_webhook(${orgId}, 'ping', '{}'::jsonb, ${endpointId}) as n`;
    expect(queued!.n).toBe(1);
    await deliverWebhooks(db.app, log, { allowPrivate: true });
    const [first] = await db.app<{ status: string; attempts: number; wait: number }[]>`
      select status, attempts, extract(epoch from next_attempt_at - now())::int as wait
      from callingagex.webhook_deliveries where event_type = 'ping'`;
    expect(first).toMatchObject({ status: 'pending', attempts: 1 });
    expect(first!.wait).toBeGreaterThan(50);
    // Fast-forward through every retry.
    for (let i = 1; i < MAX_ATTEMPTS; i += 1) {
      await db.app`update callingagex.webhook_deliveries set next_attempt_at = now() where event_type = 'ping'`;
      await deliverWebhooks(db.app, log, { allowPrivate: true });
    }
    const [last] = await db.app`
      select status, attempts, last_error from callingagex.webhook_deliveries where event_type = 'ping'`;
    expect(last).toEqual({ status: 'failed', attempts: MAX_ATTEMPTS, last_error: 'HTTP 500' });
    respondWith = 200;
  });

  it('refuses to deliver to private addresses (SSRF)', async () => {
    await expect(assertPublicDestination('http://127.0.0.1/x')).rejects.toThrow(/private/);
    await expect(assertPublicDestination('https://[::1]/x')).rejects.toThrow(/private/);
    await expect(
      assertPublicDestination('https://evil.example/x', async () => [{ address: '10.0.0.5' }]),
    ).rejects.toThrow(/private/);
    await expect(
      assertPublicDestination('https://ok.example/x', async () => [{ address: '93.184.216.34' }]),
    ).resolves.toBeUndefined();
    // Without allowPrivate, a delivery to the local test server is refused and retried.
    await db.app`select callingagex.emit_webhook(${orgId}, 'ping', '{}'::jsonb, ${endpointId})`;
    const before = received.length;
    await deliverWebhooks(db.app, log);
    expect(received.length).toBe(before);
    const [d] = await db.app`
      select last_error from callingagex.webhook_deliveries where event_type = 'ping' and status = 'pending'`;
    expect(d!.last_error).toMatch(/private/);
  });
});
