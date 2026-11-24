import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ProviderError } from './errors';
import { startFakeHumanAwaaz, type FakeHumanAwaaz } from './fake';
import { createHumanAwaazProvider } from './humanawaaz';
import { billableMinutes, type ProviderRequestLog, type VoiceProvider } from './types';

let fake: FakeHumanAwaaz;
let provider: VoiceProvider;
const log: ProviderRequestLog[] = [];

beforeAll(async () => {
  fake = await startFakeHumanAwaaz();
  provider = createHumanAwaazProvider({
    apiKey: fake.apiKey,
    baseUrl: fake.url,
    retryDelaysMs: [5, 5, 5],
    onRequest: (entry) => log.push(entry),
  });
  fake.addAgent({
    agent_id: 'live-1',
    name: 'Priya',
    state: 'live',
    phone_number: '+918000000001',
  });
  fake.addAgent({ agent_id: 'draft-1', name: 'Draft', state: 'draft' });
});

afterAll(async () => {
  await fake.close();
});

beforeEach(() => {
  log.length = 0;
});

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (err) {
    return (err as ProviderError).code;
  }
};

describe('HumanAwaaz adapter (against the fake API)', () => {
  it('lists and fetches agents in provider-neutral form', async () => {
    const agents = await provider.listAgents();
    expect(agents.map((a) => a.externalId).sort()).toEqual(['draft-1', 'live-1']);
    expect(await provider.getAgent('live-1')).toMatchObject({
      externalId: 'live-1',
      name: 'Priya',
      state: 'live',
      phoneNumber: '+918000000001',
    });
  });

  it('maps errors to internal codes', async () => {
    expect(await code(provider.getAgent('nope'))).toBe('not_found');
    const noKey = createHumanAwaazProvider({
      apiKey: 'wrong',
      baseUrl: fake.url,
      retryDelaysMs: [],
    });
    expect(await code(noKey.listAgents())).toBe('auth_failed');
    const missing = createHumanAwaazProvider({ apiKey: undefined, baseUrl: fake.url });
    expect(await code(missing.listAgents())).toBe('not_configured');
    expect(await code(provider.placeTestCall('draft-1', '+919876543210'))).toBe('rejected');
  });

  it('a test call shows up in the call list with transcript and summary', async () => {
    fake.queueOutcomes({
      status: 'answered',
      durationSeconds: 125,
      summary: 'Interested',
      transcript: 'Agent: Hi',
    });
    await provider.placeTestCall('live-1', '+919876543210', 'Aryan');
    const { calls } = await provider.listCalls('live-1', { days: 1, toNumber: '+919876543210' });
    expect(calls[0]).toMatchObject({
      toNumber: '+919876543210',
      status: 'answered',
      durationSeconds: 125,
      summary: 'Interested',
    });
    expect(billableMinutes(calls[0]!)).toBe(3);
    expect(await provider.getCall(calls[0]!.externalId)).toMatchObject({
      externalId: calls[0]!.externalId,
    });
  });

  it('unknown statuses are treated as failed (never billed) and kept raw', async () => {
    fake.queueOutcomes({ status: 'voicemail' });
    await provider.placeTestCall('live-1', '+919811111111');
    const { calls } = await provider.listCalls('live-1', { toNumber: '+919811111111' });
    expect(calls[0]).toMatchObject({ status: 'failed', rawStatus: 'voicemail' });
    expect(billableMinutes(calls[0]!)).toBe(0);
  });

  it('402 no_minutes means our provider pool is empty', async () => {
    fake.poolMinutes = 0;
    const err = await provider
      .placeTestCall('live-1', '+919876543210')
      .catch((e) => e as ProviderError);
    expect(err).toMatchObject({ code: 'pool_empty', providerCode: 'no_minutes', status: 402 });
    fake.poolMinutes = 1000;
  });

  it('GET requests retry transient failures; POST requests never do', async () => {
    fake.failNext('/rasen/agents', 503, { detail: 'busy' }, 2);
    expect((await provider.listAgents()).length).toBe(2);
    expect(log.filter((l) => l.pathTemplate === '/rasen/agents').map((l) => l.statusCode)).toEqual([
      503, 503, 200,
    ]);

    const before = fake.calls.length;
    fake.failNext('/rasen/agents/live-1/test-call', 503);
    expect(await code(provider.placeTestCall('live-1', '+919822222222'))).toBe('unavailable');
    expect(fake.calls.length).toBe(before);
    expect(log.filter((l) => l.pathTemplate.endsWith('test-call'))).toHaveLength(1);
  });

  it('dispatch jobs: one per agent; a second start returns the running job', async () => {
    fake.callDelayMs = 60_000;
    const first = await provider.startDispatch('live-1', ['+919800000001', '+919800000002']);
    expect(first).toMatchObject({ state: 'running', total: 2 });
    const second = await provider.startDispatch('live-1', ['+919800000003']);
    expect(second.total).toBe(2);
    expect((await provider.getDispatch('live-1'))?.state).toBe('running');
    expect((await provider.stopDispatch('live-1'))?.state).toBe('stopped');
    fake.callDelayMs = 0;
    expect(
      log.find((l) => l.pathTemplate === '/rasen/agents/:id/calls' && l.method === 'POST')
        ?.numbersCount,
    ).toBe(2);
  });

  it('logs every request without phone numbers', async () => {
    await provider.listCalls('live-1', { toNumber: '+919876543210' });
    expect(JSON.stringify(log)).not.toContain('9876543210');
  });
});
