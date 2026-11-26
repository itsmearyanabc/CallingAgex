import { randomUUID } from 'node:crypto';
import { withService } from '@agex/db';
import { startTestDatabase, type TestDatabase } from '@agex/db/testing';
import { createHumanAwaazProvider, type VoiceProvider } from '@agex/providers';
import { startFakeHumanAwaaz, type FakeHumanAwaaz } from '@agex/providers/fake';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkTestCall, sendTestCall, syncAgents, verifyLink } from './agent-jobs';

let db: TestDatabase;
let fake: FakeHumanAwaaz;
let provider: VoiceProvider;
const log = { info: vi.fn(), error: vi.fn() };
const checks: { id: string; delay: number }[] = [];
const enqueueCheck = async (id: string, delay: number) => {
  checks.push({ id, delay });
};

let orgId: string;
let agentId: string;
let providerAgentId: string;

async function wallet() {
  const [w] = await db.app<{ available_minutes: number; held_minutes: number }[]>`
    select available_minutes, held_minutes from callingagex.wallets where org_id = ${orgId}`;
  return w!;
}

/** What the API does when a customer requests a test call. */
async function requestTestCall(number: string, staff = false): Promise<string> {
  const id = randomUUID();
  await withService(db.app, async (tx) => {
    let holdId: string | null = null;
    if (!staff) {
      const [h] = await tx<{ id: string }[]>`
        select callingagex.reserve_minutes(${orgId}, 5, 'test_call', ${id}, ${`testcall:${id}`}) as id`;
      holdId = h!.id;
    }
    await tx`insert into callingagex.test_calls (id, org_id, agent_id, provider_agent_id, to_number, hold_id, requested_by, is_staff_test)
             values (${id}, ${orgId}, ${agentId}, ${providerAgentId}, ${number}, ${holdId}, ${randomUUID()}, ${staff})`;
  });
  return id;
}

async function testCall(id: string) {
  const [row] = await db.app`select * from callingagex.test_calls where id = ${id}`;
  return row!;
}

beforeAll(async () => {
  db = await startTestDatabase();
  fake = await startFakeHumanAwaaz();
  provider = createHumanAwaazProvider({
    apiKey: fake.apiKey,
    baseUrl: fake.url,
    retryDelaysMs: [],
  });
  fake.addAgent({
    agent_id: 'ext-live',
    name: 'Priya',
    state: 'live',
    phone_number: '+918000000001',
  });
  fake.addAgent({ agent_id: 'ext-unassigned', name: 'Spare', state: 'draft' });

  const owner = randomUUID();
  await withService(db.app, async (tx) => {
    const [o] = await tx<{ id: string }[]>`
      insert into callingagex.organizations (name, slug, created_by) values ('Jobs Org', ${'j-' + randomUUID().slice(0, 8)}, ${owner}) returning id`;
    orgId = o!.id;
    const [a] = await tx<{ id: string }[]>`
      insert into callingagex.agents (org_id, display_name, created_by) values (${orgId}, 'Priya', ${owner}) returning id`;
    agentId = a!.id;
    const [v] = await tx<{ id: string }[]>`
      insert into callingagex.agent_versions (agent_id, org_id, version_no, config, status, created_by)
      values (${agentId}, ${orgId}, 1, '{}'::jsonb, 'live', ${owner}) returning id`;
    await tx`update callingagex.agents set live_version_id = ${v!.id} where id = ${agentId}`;
    await tx`select callingagex.refresh_agent_status(${agentId})`;
    const [pa] = await tx<{ id: string }[]>`
      insert into callingagex.provider_agents (provider_account_id, external_agent_id, org_id, agent_id, linked_at)
      select id, 'ext-live', ${orgId}, ${agentId}, now() from callingagex.provider_accounts where provider_code = 'humanawaaz'
      returning id`;
    providerAgentId = pa!.id;
    await tx`select callingagex.credit_minutes(${orgId}, 'grant', 30, 0, null, 'seed', 'grant_credit', 'system', null, 'seed')`;
  });
}, 120_000);

afterAll(async () => {
  await fake?.close();
  await db?.stop();
});

beforeEach(() => {
  checks.length = 0;
});

describe('agent sync and link verification', () => {
  it('verifies a linked agent and records its caller number', async () => {
    expect(await verifyLink(db.app, provider, providerAgentId, log)).toBe('verified');
    const [row] =
      await db.app`select state, phone_number, verified_at from callingagex.provider_agents where id = ${providerAgentId}`;
    expect(row).toMatchObject({ state: 'live', phone_number: '+918000000001' });
    expect(row!.verified_at).not.toBeNull();
  });

  it('a wrong agent id is reported, not verified', async () => {
    const [row] = await db.app<{ id: string }[]>`
      insert into callingagex.provider_agents (provider_account_id, external_agent_id)
      select id, 'typo-id' from callingagex.provider_accounts where provider_code = 'humanawaaz' returning id`;
    expect(await verifyLink(db.app, provider, row!.id, log)).toBe('not_found');
  });

  it('sync mirrors all voice agents and pauses ours if it is unpublished in the studio', async () => {
    await syncAgents(db.app, provider, log);
    const all =
      await db.app`select external_agent_id, agent_id from callingagex.provider_agents order by external_agent_id`;
    expect(all.map((r) => r.external_agent_id)).toEqual(
      expect.arrayContaining(['ext-live', 'ext-unassigned']),
    );

    fake.agents.get('ext-live')!.state = 'paused';
    await syncAgents(db.app, provider, log);
    let [agent] =
      await db.app`select status, paused_reason from callingagex.agents where id = ${agentId}`;
    expect(agent).toEqual({ status: 'paused', paused_reason: 'platform' });

    fake.agents.get('ext-live')!.state = 'live';
    await syncAgents(db.app, provider, log);
    [agent] =
      await db.app`select status, paused_reason from callingagex.agents where id = ${agentId}`;
    expect(agent).toEqual({ status: 'live', paused_reason: null });
  });

  it('a voice agent deleted at the provider is flagged', async () => {
    fake.agents.delete('ext-unassigned');
    const result = await syncAgents(db.app, provider, log);
    expect(result.missing).toBe(1);
  });

  it('skips quietly when no API key is configured', async () => {
    const unconfigured = createHumanAwaazProvider({ apiKey: undefined, baseUrl: fake.url });
    expect(await syncAgents(db.app, unconfigured, log)).toEqual({ synced: 0, missing: 0 });
  });
});

describe('test calls', () => {
  it('places the call, finds the result, bills whole minutes and releases the hold', async () => {
    fake.queueOutcomes({
      status: 'answered',
      durationSeconds: 125,
      summary: 'Wants a demo',
      transcript: 'Agent: Hi\nCustomer: Hello',
    });
    const id = await requestTestCall('+919876543210');
    expect(await wallet()).toEqual({ available_minutes: 25, held_minutes: 5 });

    expect(await sendTestCall(db.app, provider, id, enqueueCheck, log)).toBe('sent');
    expect(checks).toEqual([{ id, delay: 10 }]);
    expect(await checkTestCall(db.app, provider, id, enqueueCheck)).toBe('completed');

    expect(await testCall(id)).toMatchObject({
      status: 'completed',
      call_status: 'answered',
      duration_seconds: 125,
      billed_minutes: 3,
      summary: 'Wants a demo',
    });
    expect(await wallet()).toEqual({ available_minutes: 27, held_minutes: 0 });
    // Idempotent: checking again changes nothing.
    expect(await checkTestCall(db.app, provider, id, enqueueCheck)).toBe('skipped');
    expect(await db.app`select * from callingagex.check_wallet_invariants()`).toHaveLength(0);
  });

  it('unanswered calls cost nothing', async () => {
    fake.queueOutcomes({ status: 'no_answer' });
    const id = await requestTestCall('+919811111111');
    await sendTestCall(db.app, provider, id, enqueueCheck, log);
    await checkTestCall(db.app, provider, id, enqueueCheck);
    expect(await testCall(id)).toMatchObject({ call_status: 'no_answer', billed_minutes: 0 });
    expect(await wallet()).toEqual({ available_minutes: 27, held_minutes: 0 });
  });

  it('staff test calls are never charged', async () => {
    fake.queueOutcomes({ status: 'answered', durationSeconds: 300, transcript: 'x' });
    const id = await requestTestCall('+919822222222', true);
    await sendTestCall(db.app, provider, id, enqueueCheck, log);
    await checkTestCall(db.app, provider, id, enqueueCheck);
    expect(await testCall(id)).toMatchObject({ status: 'completed', billed_minutes: 5 });
    expect(await wallet()).toEqual({ available_minutes: 27, held_minutes: 0 });
  });

  it('keeps checking until the call appears, then gives up at the deadline', async () => {
    fake.callDelayMs = 60_000; // call not visible yet
    const id = await requestTestCall('+919833333333');
    await sendTestCall(db.app, provider, id, enqueueCheck, log);
    expect(await checkTestCall(db.app, provider, id, enqueueCheck)).toBe('waiting');
    await db.app`update callingagex.test_calls set check_until = now() - interval '1 second' where id = ${id}`;
    expect(await checkTestCall(db.app, provider, id, enqueueCheck)).toBe('no_result');
    expect(await wallet()).toEqual({ available_minutes: 27, held_minutes: 0 });
    fake.callDelayMs = 0;
  });

  it('does not place a test call while a bulk job is running on the agent', async () => {
    fake.callDelayMs = 60_000;
    await provider.startDispatch('ext-live', ['+919800000009']);
    const id = await requestTestCall('+919844444444');
    expect(await sendTestCall(db.app, provider, id, enqueueCheck, log)).toBe('failed');
    expect(await testCall(id)).toMatchObject({ status: 'failed', error_code: 'agent_busy' });
    await provider.stopDispatch('ext-live');
    fake.callDelayMs = 0;
  });

  it('a lost response is reconciled by checking instead of calling twice', async () => {
    fake.failNext('/rasen/agents/ext-live/test-call', 503);
    const before = fake.calls.length;
    const id = await requestTestCall('+919855555555');
    expect(await sendTestCall(db.app, provider, id, enqueueCheck, log)).toBe('sent');
    expect(fake.calls.length).toBe(before);
    expect(checks).toHaveLength(1);
  });

  it('an empty provider pool fails the call, refunds the hold and pauses calling platform-wide', async () => {
    // Close the call left open by the previous test (its hold goes back to the wallet).
    await db.app`select callingagex.release_hold(hold_id) from callingagex.test_calls where status = 'sent' and hold_id is not null`;
    await db.app`update callingagex.test_calls set status = 'failed' where status = 'sent'`;
    fake.poolMinutes = 0;
    const id = await requestTestCall('+919866666666');
    expect(await sendTestCall(db.app, provider, id, enqueueCheck, log)).toBe('failed');
    expect(await testCall(id)).toMatchObject({ status: 'failed', error_code: 'pool_empty' });
    const [flags] =
      await db.app`select dispatch_paused, dispatch_paused_reason from callingagex.platform_flags`;
    expect(flags).toEqual({ dispatch_paused: true, dispatch_paused_reason: 'provider_pool_empty' });

    const next = await requestTestCall('+919877777777');
    expect(await sendTestCall(db.app, provider, next, enqueueCheck, log)).toBe('failed');
    expect(await testCall(next)).toMatchObject({ error_code: 'platform_paused' });
    expect((await wallet()).held_minutes).toBe(0);
  });
});
