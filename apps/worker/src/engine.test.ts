import { randomUUID } from 'node:crypto';
import { withService } from '@agex/db';
import { startTestDatabase, type TestDatabase } from '@agex/db/testing';
import { createHumanAwaazProvider, type VoiceProvider } from '@agex/providers';
import { startFakeHumanAwaaz, type FakeHumanAwaaz } from '@agex/providers/fake';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { importContacts } from './contacts-import';
import { ingestAgentCalls, processLane, type EngineDeps } from './engine';

/**
 * Calling-engine scenarios against a real Postgres and the fake HumanAwaaz API (design §5.11).
 */

let db: TestDatabase;
let fake: FakeHumanAwaaz;
let provider: VoiceProvider;
let deps: EngineDeps;
const log = { info: vi.fn(), error: vi.fn() };
// Monday 23 Nov 2026, 11:00 India time: inside the default 10:00–19:00 Mon–Sat window.
const MONDAY_11 = new Date('2026-11-23T05:30:00Z');

interface Setup {
  orgId: string;
  agentId: string;
  laneId: string;
  ext: string;
  listId: string;
}

async function setupOrg(minutes: number): Promise<Setup> {
  const owner = randomUUID();
  const ext = `ext-${randomUUID().slice(0, 8)}`;
  fake.addAgent({ agent_id: ext, state: 'live' });
  return withService(db.app, async (tx) => {
    const [o] = await tx<{ id: string }[]>`
      insert into callingagex.organizations (name, slug, created_by) values ('Org', ${'o-' + randomUUID().slice(0, 8)}, ${owner}) returning id`;
    const orgId = o!.id;
    await tx`insert into callingagex.org_settings (org_id) values (${orgId})`;
    const [a] = await tx<{ id: string }[]>`
      insert into callingagex.agents (org_id, display_name, created_by) values (${orgId}, 'Agent', ${owner}) returning id`;
    const [v] = await tx<{ id: string }[]>`
      insert into callingagex.agent_versions (agent_id, org_id, version_no, config, status, created_by)
      values (${a!.id}, ${orgId}, 1, '{}'::jsonb, 'live', ${owner}) returning id`;
    await tx`update callingagex.agents set live_version_id = ${v!.id} where id = ${a!.id}`;
    await tx`select callingagex.refresh_agent_status(${a!.id})`;
    const [pa] = await tx<{ id: string }[]>`
      insert into callingagex.provider_agents (provider_account_id, external_agent_id, org_id, agent_id, state, verified_at, linked_at)
      select id, ${ext}, ${orgId}, ${a!.id}, 'live', now(), now() from callingagex.provider_accounts where provider_code = 'humanawaaz' returning id`;
    await tx`insert into callingagex.agent_lanes (provider_agent_id, org_id) values (${pa!.id}, ${orgId})`;
    if (minutes > 0) {
      await tx`select callingagex.credit_minutes(${orgId}, 'grant', ${minutes}, 500, null, ${randomUUID()}, 'grant_credit', 'system', null, 'test')`;
    }
    const [l] = await tx<{ id: string }[]>`
      insert into callingagex.contact_lists (org_id, name, created_by) values (${orgId}, 'Leads', ${owner}) returning id`;
    return { orgId, agentId: a!.id, laneId: pa!.id, ext, listId: l!.id };
  });
}

let phoneCounter = 7_000_000_000;
const nextPhone = () => `+91${++phoneCounter}`;

/** Creates a running campaign with `n` recipients (what the launch API does). */
async function campaign(s: Setup, n: number): Promise<{ id: string; phones: string[] }> {
  const phones = Array.from({ length: n }, nextPhone);
  const id = await withService(db.app, async (tx) => {
    const [c] = await tx<{ id: string }[]>`
      insert into callingagex.campaigns (org_id, agent_id, name, purpose, status, started_at, created_by,
                                         window_start, window_end, days_of_week)
      values (${s.orgId}, ${s.agentId}, 'Test', 'service', 'running', now(), ${randomUUID()}, '10:00', '19:00', '{1,2,3,4,5,6}')
      returning id`;
    for (const phone of phones) {
      await tx`insert into callingagex.campaign_recipients (org_id, campaign_id, phone_e164) values (${s.orgId}, ${c!.id}, ${phone})`;
    }
    return c!.id;
  });
  return { id, phones };
}

async function runLane(s: Setup, steps = 40) {
  for (let i = 0; i < steps; i++) await processLane(deps, s.laneId);
}

async function statusCounts(campaignId: string) {
  const rows = await db.app<{ status: string; n: number }[]>`
    select status, count(*)::int as n from callingagex.campaign_recipients where campaign_id = ${campaignId} group by status`;
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
}

async function campaignRow(id: string) {
  const [c] = await db.app<{ status: string; blocked_reason: string | null }[]>`
    select status, blocked_reason from callingagex.campaigns where id = ${id}`;
  return c!;
}

async function wallet(orgId: string) {
  const [w] = await db.app<
    { available_minutes: number; held_minutes: number; deficit_minutes: number }[]
  >`
    select available_minutes, held_minutes, deficit_minutes from callingagex.wallets where org_id = ${orgId}`;
  return w!;
}

const dialedTimes = (phone: string) => fake.calls.filter((c) => c.to_number === phone).length;

beforeAll(async () => {
  db = await startTestDatabase();
  fake = await startFakeHumanAwaaz();
  provider = createHumanAwaazProvider({
    apiKey: fake.apiKey,
    baseUrl: fake.url,
    retryDelaysMs: [],
  });
  deps = {
    sql: db.app,
    provider,
    log,
    now: () => MONDAY_11,
    closeGraceMs: { normal: 0, uncertain: 0 },
  };
}, 120_000);

afterAll(async () => {
  await fake?.close();
  await db?.stop();
});

beforeEach(async () => {
  fake.callDelayMs = 0;
  fake.poolMinutes = 1_000_000;
  await db.app`update callingagex.platform_flags set dispatch_paused = false, dispatch_paused_reason = null`;
});

describe('calling engine', () => {
  it('runs a 60-person campaign in batches; every answered minute is billed exactly once', async () => {
    const s = await setupOrg(1000);
    const { id, phones } = await campaign(s, 60);
    const outcomes = phones.map((_, i) =>
      i % 3 === 0
        ? { status: 'answered', durationSeconds: 61 + i, transcript: 'Agent: Hi', summary: 'ok' }
        : i % 3 === 1
          ? { status: 'no_answer' }
          : { status: 'busy' },
    );
    fake.queueOutcomes(...outcomes);
    await runLane(s, 30);

    expect(await campaignRow(id)).toMatchObject({ status: 'completed' });
    const counts = await statusCounts(id);
    expect(counts).toEqual({ answered: 20, no_answer: 20, busy: 20 });
    for (const phone of phones) expect(dialedTimes(phone)).toBe(1);

    const expectedMinutes = outcomes.reduce(
      (sum, o) => sum + (o.status === 'answered' ? Math.ceil((o.durationSeconds ?? 0) / 60) : 0),
      0,
    );
    const [billed] = await db.app<
      { m: number }[]
    >`select sum(billed_minutes)::int as m from callingagex.calls where campaign_id = ${id}`;
    expect(billed!.m).toBe(expectedMinutes);
    expect(await wallet(s.orgId)).toEqual({
      available_minutes: 1000 - expectedMinutes,
      held_minutes: 0,
      deficit_minutes: 0,
    });
    const [chunks] = await db.app<
      { n: number }[]
    >`select count(*)::int as n from callingagex.dispatch_chunks where campaign_id = ${id}`;
    expect(chunks!.n).toBe(3); // 25 + 25 + 10
    expect(await db.app`select * from callingagex.check_wallet_invariants()`).toHaveLength(0);
  });

  it('never sends a batch without enough minutes reserved', async () => {
    const s = await setupOrg(10); // 25 × 2 min would be needed
    const { id, phones } = await campaign(s, 30);
    await runLane(s, 3);
    expect(await campaignRow(id)).toEqual({
      status: 'running',
      blocked_reason: 'insufficient_minutes',
    });
    expect(phones.some((p) => dialedTimes(p) > 0)).toBe(false);
  });

  it('skips numbers on the do-not-call list at send time', async () => {
    const s = await setupOrg(500);
    const { id, phones } = await campaign(s, 5);
    await db.app`insert into callingagex.suppression_entries (org_id, phone_e164, reason, source) values (${s.orgId}, ${phones[0]!}, 'opt_out', 'customer')`;
    await db.app`insert into callingagex.suppression_entries (org_id, phone_e164, reason, source) values (null, ${phones[1]!}, 'complaint', 'staff')`;
    await runLane(s, 10);
    expect(dialedTimes(phones[0]!)).toBe(0);
    expect(dialedTimes(phones[1]!)).toBe(0);
    const counts = await statusCounts(id);
    expect(counts.skipped).toBe(2);
  });

  it('does not send while another job is running on the agent', async () => {
    const s = await setupOrg(500);
    fake.callDelayMs = 60_000;
    await provider.startDispatch(s.ext, ['+919999999999']);
    const { id, phones } = await campaign(s, 3);
    await runLane(s, 3);
    expect(await campaignRow(id)).toMatchObject({ blocked_reason: 'agent_busy' });
    expect(phones.some((p) => dialedTimes(p) > 0)).toBe(false);
    await provider.stopDispatch(s.ext);
  });

  it('an empty provider pool pauses all calling and returns the reserved minutes', async () => {
    const s = await setupOrg(500);
    fake.poolMinutes = 0;
    const { id } = await campaign(s, 5);
    await runLane(s, 3);
    const [flags] =
      await db.app`select dispatch_paused, dispatch_paused_reason from callingagex.platform_flags`;
    expect(flags).toEqual({ dispatch_paused: true, dispatch_paused_reason: 'provider_pool_empty' });
    expect(await statusCounts(id)).toEqual({ pending: 5 });
    expect(await wallet(s.orgId)).toMatchObject({ available_minutes: 500, held_minutes: 0 });
    // While paused, nothing is sent.
    fake.poolMinutes = 1000;
    await runLane(s, 3);
    expect(await campaignRow(id)).toMatchObject({ blocked_reason: 'platform_paused' });
  });

  it('a lost response is checked, not resent: nobody is called twice', async () => {
    const s = await setupOrg(500);
    const { id, phones } = await campaign(s, 4);
    fake.failNext(`/rasen/agents/${s.ext}/calls`, 503, { detail: 'gateway timeout' });
    await runLane(s, 15);
    expect(await campaignRow(id)).toMatchObject({ status: 'completed' });
    for (const phone of phones) expect(dialedTimes(phone)).toBe(1);
  });

  it('stopping mid-batch stops the provider job and never re-dials', async () => {
    const s = await setupOrg(500);
    fake.callDelayMs = 60_000; // calls stay "in progress"
    const { id, phones } = await campaign(s, 5);
    await processLane(deps, s.laneId); // builds and sends the batch
    expect((await provider.getDispatch(s.ext))?.state).toBe('running');

    // What the API does when the customer clicks Stop.
    await db.app`update callingagex.campaigns set status = 'stopped' where id = ${id}`;
    await db.app`update callingagex.dispatch_chunks set stop_requested = true where campaign_id = ${id}`;
    await runLane(s, 5);
    expect((await provider.getDispatch(s.ext))?.state).toBe('stopped');
    const counts = await statusCounts(id);
    expect(counts.queued ?? 0).toBe(0);
    expect(counts.dispatched ?? 0).toBe(0);
    expect(await wallet(s.orgId)).toMatchObject({ held_minutes: 0 });
    await runLane(s, 5);
    for (const phone of phones) expect(dialedTimes(phone)).toBe(1);
  });

  it('does not call outside the calling window', async () => {
    const s = await setupOrg(500);
    const { id, phones } = await campaign(s, 3);
    const lateDeps = { ...deps, now: () => new Date('2026-11-23T15:00:00Z') }; // 20:30 IST
    for (let i = 0; i < 3; i++) await processLane(lateDeps, s.laneId);
    expect(await campaignRow(id)).toMatchObject({ blocked_reason: 'outside_window' });
    expect(phones.some((p) => dialedTimes(p) > 0)).toBe(false);
  });

  it('a later provider retry of the same number upgrades the result and is billed', async () => {
    const s = await setupOrg(500);
    fake.queueOutcomes({ status: 'no_answer' });
    const { id, phones } = await campaign(s, 1);
    await runLane(s, 10);
    expect(await statusCounts(id)).toEqual({ no_answer: 1 });

    // The provider calls the number again on its own, and this time it is answered.
    fake.queueOutcomes({ status: 'answered', durationSeconds: 95, transcript: 'x' });
    await provider.startDispatch(s.ext, [phones[0]!]);
    const [pa] = await db.app<
      {
        id: string;
        external_agent_id: string;
        agent_id: string;
        org_id: string;
        state: string;
        provider_account_id: string;
      }[]
    >`
      select id, external_agent_id, agent_id, org_id, state, provider_account_id from callingagex.provider_agents where id = ${s.laneId}`;
    await ingestAgentCalls(deps, pa!, new Date(Date.now() - 3_600_000));
    expect(await statusCounts(id)).toEqual({ answered: 1 });
    expect(await wallet(s.orgId)).toMatchObject({ available_minutes: 498 });
  });

  it('ingesting the same calls twice changes nothing; unknown calls go to staff review', async () => {
    const s = await setupOrg(500);
    await campaign(s, 2);
    await runLane(s, 10);
    // A call placed outside Calling Agex (e.g. from the studio).
    await provider.placeTestCall(s.ext, '+919000000001');
    const [pa] = await db.app<
      {
        id: string;
        external_agent_id: string;
        agent_id: string;
        org_id: string;
        state: string;
        provider_account_id: string;
      }[]
    >`
      select id, external_agent_id, agent_id, org_id, state, provider_account_id from callingagex.provider_agents where id = ${s.laneId}`;
    const before = await wallet(s.orgId);
    await ingestAgentCalls(deps, pa!, new Date(Date.now() - 3_600_000));
    await ingestAgentCalls(deps, pa!, new Date(Date.now() - 3_600_000));
    expect(await wallet(s.orgId)).toEqual(before);
    const [orphan] =
      await db.app`select origin, billing_state, billed_minutes from callingagex.calls where to_number = '+919000000001'`;
    expect(orphan).toEqual({ origin: 'orphan', billing_state: 'review', billed_minutes: 0 });
    const [n] = await db.app<
      { n: number }[]
    >`select count(*)::int as n from callingagex.calls where org_id = ${s.orgId}`;
    expect(n!.n).toBe(3);
    expect(await db.app`select * from callingagex.check_wallet_invariants()`).toHaveLength(0);
  });
});

describe('contact import', () => {
  it('normalises numbers, removes duplicates, reports bad rows and fills the list', async () => {
    const s = await setupOrg(0);
    const csv = [
      'Name,Mobile,Email',
      'Ravi,98765 43210,ravi@example.com',
      '"Sharma, Priya",+91 98111 11111,',
      'Dup,9876543210,',
      'Bad,12345,',
      'Foreign,+14155552671,',
      'Landline,022-2345-6789,',
    ].join('\n');
    const [imp] = await db.app<{ id: string }[]>`
      insert into callingagex.contact_imports (org_id, list_id, file_name, column_mapping, options, raw_csv, created_by)
      values (${s.orgId}, ${s.listId}, 'leads.csv', ${db.app.json({ phone: 1, name: 0, email: 2 })},
              ${db.app.json({ consent_status: 'obtained', consent_source: 'Website form' })}, ${csv}, ${randomUUID()})
      returning id`;
    expect(await importContacts(db.app, imp!.id, log)).toBe('completed');
    const [result] = await db.app`
      select status, imported, updated, invalid, duplicate_in_file, raw_csv, report from callingagex.contact_imports where id = ${imp!.id}`;
    expect(result).toMatchObject({
      status: 'completed',
      imported: 3,
      updated: 0,
      invalid: 2,
      duplicate_in_file: 1,
      raw_csv: null,
    });
    expect((result!.report as { reason: string }[]).map((r) => r.reason)).toEqual([
      'Invalid number',
      'Not an Indian number',
    ]);
    const contacts = await db.app`
      select c.phone_e164, c.name, c.email, c.consent_status from callingagex.contacts c
      join callingagex.contact_list_members m on m.contact_id = c.id and m.list_id = ${s.listId}
      order by c.phone_e164`;
    expect(contacts).toEqual([
      { phone_e164: '+912223456789', name: 'Landline', email: null, consent_status: 'obtained' },
      {
        phone_e164: '+919811111111',
        name: 'Sharma, Priya',
        email: null,
        consent_status: 'obtained',
      },
      {
        phone_e164: '+919876543210',
        name: 'Ravi',
        email: 'ravi@example.com',
        consent_status: 'obtained',
      },
    ]);
    // Re-importing updates instead of duplicating.
    const [again] = await db.app<{ id: string }[]>`
      insert into callingagex.contact_imports (org_id, list_id, file_name, column_mapping, raw_csv, created_by)
      values (${s.orgId}, ${s.listId}, 'again.csv', ${db.app.json({ phone: 1, name: 0 })}, ${'Name,Mobile\nRavi K,9876543210'}, ${randomUUID()})
      returning id`;
    await importContacts(db.app, again!.id, log);
    const [r2] =
      await db.app`select imported, updated from callingagex.contact_imports where id = ${again!.id}`;
    expect(r2).toEqual({ imported: 0, updated: 1 });
  });
});
