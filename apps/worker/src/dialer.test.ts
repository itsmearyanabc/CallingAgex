import { randomUUID } from 'node:crypto';
import { startTestDatabase, type TestDatabase } from '@agex/db/testing';
import { createPlivo } from '@agex/providers';
import { startFakePlivo, type FakePlivo } from '@agex/providers/fake-plivo';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dialerTick, type DialerConfig } from './dialer';
import { finalizeVoiceCall, sweepVoiceCalls } from './finalize';
import { placeTestCall } from './test-call';

let db: TestDatabase;
let fake: FakePlivo;
const log = { info: vi.fn(), error: vi.fn() };
// Wednesday 25 Nov 2026, 12:00 India time: inside every calling window.
const NOON_IST = new Date('2026-11-25T06:30:00Z');
const owner = randomUUID();

function cfg(overrides: Partial<DialerConfig> = {}): DialerConfig {
  return {
    plivo: createPlivo({ authId: fake.authId, authToken: fake.authToken, baseUrl: fake.url }),
    fromNumber: '+918012345678',
    publicBaseUrl: 'https://callingagex.example',
    cps: 2,
    maxConcurrent: 20,
    now: () => NOON_IST,
    ...overrides,
  };
}

/** An organization with a live agent and a running campaign calling `phones`. */
async function setup(phones: string[], minutes: number) {
  const [o] = await db.app<{ id: string }[]>`
    insert into callingagex.organizations (name, slug, created_by) values ('Dial', ${'d-' + randomUUID().slice(0, 8)}, ${owner}) returning id`;
  const orgId = o!.id;
  await db.app`insert into callingagex.org_settings (org_id) values (${orgId})`;
  if (minutes) {
    await db.app`select callingagex.credit_minutes(${orgId}, 'grant', ${minutes}, 500, null, ${randomUUID()}, 'grant_credit', 'staff', ${owner}, 't')`;
  }
  const [a] = await db.app<{ id: string }[]>`
    insert into callingagex.agents (org_id, display_name, created_by) values (${orgId}, 'Asha', ${owner}) returning id`;
  const [v] = await db.app<{ id: string }[]>`
    insert into callingagex.agent_versions (agent_id, org_id, version_no, config, status, created_by)
    values (${a!.id}, ${orgId}, 1, '{}'::jsonb, 'live', ${owner}) returning id`;
  await db.app`update callingagex.agents set live_version_id = ${v!.id} where id = ${a!.id}`;
  await db.app`select callingagex.refresh_agent_status(${a!.id})`;
  const [k] = await db.app<{ id: string }[]>`
    insert into callingagex.campaigns (org_id, agent_id, name, purpose, source_list_ids, created_by, status,
      window_start, window_end, days_of_week, est_minutes_per_call, started_at)
    values (${orgId}, ${a!.id}, 'Nov', 'service', '{}', ${owner}, 'running', '10:00', '19:00', '{0,1,2,3,4,5,6}', 2, now())
    returning id`;
  for (const p of phones) {
    await db.app`insert into callingagex.campaign_recipients (org_id, campaign_id, phone_e164, name, status)
                 values (${orgId}, ${k!.id}, ${p}, 'Person', 'pending')`;
  }
  return { orgId, agentId: a!.id, campaignId: k!.id };
}

const wallet = async (orgId: string) =>
  (
    await db.app<{ available_minutes: number; held_minutes: number }[]>`
    select available_minutes, held_minutes from callingagex.wallets where org_id = ${orgId}`
  )[0]!;

/** What the API does on Plivo's callbacks (tested in the API package). */
async function hangup(vcId: string, status: string, seconds = 0) {
  await db.app`update callingagex.voice_calls
               set status = ${status}, answered_at = ${seconds ? new Date() : null}, ended_at = now(),
                   duration_seconds = ${seconds}, bill_duration_seconds = ${seconds},
                   transcript = ${db.app.json(
                     seconds
                       ? [
                           { role: 'agent', text: 'Namaste!' },
                           { role: 'caller', text: 'Haan ji' },
                         ]
                       : [],
                   )}
               where id = ${vcId}`;
}

beforeAll(async () => {
  db = await startTestDatabase();
  fake = await startFakePlivo();
}, 120_000);

afterAll(async () => {
  await fake?.close();
  await db?.stop();
});

describe('voice dialer', () => {
  it('places calls within the per-second limit, skips do-not-call numbers, and reserves minutes first', async () => {
    const { orgId, campaignId } = await setup(
      ['+919800000001', '+919800000002', '+919800000003', '+919800000004'],
      100,
    );
    await db.app`insert into callingagex.suppression_entries (org_id, phone_e164, reason, source)
                 values (${orgId}, '+919800000001', 'opt_out', 'call')`;
    expect(await dialerTick(db.app, cfg(), log)).toBe(2);

    const calls = await db.app<
      { id: string; to_number: string; status: string; request_uuid: string }[]
    >`
      select id, to_number, status, request_uuid from callingagex.voice_calls where campaign_id = ${campaignId} order by to_number`;
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.status === 'ringing' && c.to_number !== '+919800000001')).toBe(
      true,
    );
    // Plivo got our signed callback URLs and the right caller ID; it was told to detect voicemail.
    const placed = fake.callTo(calls[0]!.to_number)!;
    expect(placed.from).toBe('918012345678');
    expect(placed.answerUrl).toBe(
      `https://callingagex.example/api/telephony/plivo/answer?vc=${calls[0]!.id}`,
    );
    expect(placed.machineDetectionUrl).toContain('/machine?vc=');
    expect(await wallet(orgId)).toEqual({ available_minutes: 96, held_minutes: 4 });

    // Never more calls live at once than the limit.
    expect(await dialerTick(db.app, cfg({ maxConcurrent: 2 }), log)).toBe(0);

    // One answered (95 s → 2 billed minutes), one unanswered (free).
    await hangup(calls[0]!.id, 'completed', 95);
    await hangup(calls[1]!.id, 'no_answer');
    expect(await finalizeVoiceCall(db.app, null, calls[0]!.id, log)).toBe('finalized');
    expect(await finalizeVoiceCall(db.app, null, calls[0]!.id, log)).toBe('skipped'); // exactly once
    await finalizeVoiceCall(db.app, null, calls[1]!.id, log);
    expect(await wallet(orgId)).toEqual({ available_minutes: 98, held_minutes: 0 });
    const history = await db.app`
      select to_number, status, duration_seconds, billed_minutes, billing_state, transcript
      from callingagex.calls where campaign_id = ${campaignId} order by billed_minutes desc`;
    expect(history).toEqual([
      {
        to_number: calls[0]!.to_number,
        status: 'answered',
        duration_seconds: 95,
        billed_minutes: 2,
        billing_state: 'settled',
        transcript: 'Agent: Namaste!\nCustomer: Haan ji',
      },
      {
        to_number: calls[1]!.to_number,
        status: 'no_answer',
        duration_seconds: null,
        billed_minutes: 0,
        billing_state: 'not_billable',
        transcript: null,
      },
    ]);

    // The last contact is called next; when it ends, the campaign completes.
    expect(await dialerTick(db.app, cfg(), log)).toBe(1);
    const [last] = await db.app<{ id: string }[]>`
      select id from callingagex.voice_calls where campaign_id = ${campaignId} and ended_at is null`;
    await hangup(last!.id, 'busy');
    await finalizeVoiceCall(db.app, null, last!.id, log);
    const [k] = await db.app`select status from callingagex.campaigns where id = ${campaignId}`;
    expect(k!.status).toBe('completed');
    // The do-not-call number was never dialled.
    const [skipped] =
      await db.app`select status, skip_reason from callingagex.campaign_recipients where phone_e164 = '+919800000001' and campaign_id = ${campaignId}`;
    expect(skipped).toEqual({ status: 'skipped', skip_reason: 'do_not_call' });
    expect(fake.callTo('+919800000001')).toBeUndefined();
    expect(await db.app`select * from callingagex.check_wallet_invariants()`).toEqual([]);
  });

  it('waits when minutes run out (prepaid), and outside the calling window', async () => {
    const poor = await setup(['+919800000011'], 1);
    expect(await dialerTick(db.app, cfg(), log)).toBe(0);
    const [p] =
      await db.app`select blocked_reason from callingagex.campaigns where id = ${poor.campaignId}`;
    expect(p!.blocked_reason).toBe('insufficient_minutes');
    expect(
      await db.app`select 1 from callingagex.voice_calls where org_id = ${poor.orgId}`,
    ).toHaveLength(0);
    await db.app`update callingagex.campaigns set status = 'paused' where id = ${poor.campaignId}`;

    const night = await setup(['+919800000012'], 50);
    expect(
      await dialerTick(db.app, cfg({ now: () => new Date('2026-11-25T16:30:00Z') }), log),
    ).toBe(0); // 22:00 IST
    const [n] =
      await db.app`select blocked_reason from callingagex.campaigns where id = ${night.campaignId}`;
    expect(n!.blocked_reason).toBe('outside_window');
    await db.app`update callingagex.campaigns set status = 'paused' where id = ${night.campaignId}`;
  });

  it('bad telephony credentials pause calling platform-wide and give the minutes back', async () => {
    const { orgId, campaignId } = await setup(['+919800000021'], 20);
    const bad = cfg({
      plivo: createPlivo({ authId: fake.authId, authToken: 'wrong', baseUrl: fake.url }),
    });
    expect(await dialerTick(db.app, bad, log)).toBe(0);
    const [flags] =
      await db.app`select dispatch_paused, dispatch_paused_reason from callingagex.platform_flags where id = 1`;
    expect(flags).toEqual({
      dispatch_paused: true,
      dispatch_paused_reason: 'provider_auth_failed',
    });
    expect(await wallet(orgId)).toEqual({ available_minutes: 20, held_minutes: 0 });
    const [r] =
      await db.app`select status from callingagex.campaign_recipients where campaign_id = ${campaignId}`;
    expect(r!.status).toBe('failed');
    await db.app`update callingagex.platform_flags set dispatch_paused = false, dispatch_paused_reason = null where id = 1`;
    await db.app`update callingagex.campaigns set status = 'paused' where id = ${campaignId}`;
  });

  it('the safety sweep closes calls the provider never reported and returns their minutes', async () => {
    const { orgId } = await setup(['+919800000031'], 10);
    expect(await dialerTick(db.app, cfg(), log)).toBe(1);
    await db.app`update callingagex.voice_calls set created_at = now() - interval '30 minutes' where org_id = ${orgId}`;
    expect(await sweepVoiceCalls(db.app, null, log)).toBe(1);
    const [v] =
      await db.app`select status, hangup_cause, finalized_at is not null as done from callingagex.voice_calls where org_id = ${orgId}`;
    expect(v).toEqual({ status: 'failed', hangup_cause: 'no_provider_report', done: true });
    expect(await wallet(orgId)).toEqual({ available_minutes: 10, held_minutes: 0 });
  });

  it('test calls: placed with a 3-minute limit and no voicemail check; a failed dial gives the minutes back', async () => {
    const { orgId, agentId } = await setup([], 10);
    await db.app`update callingagex.campaigns set status = 'paused' where org_id = ${orgId}`;
    const newTest = async (to: string) => {
      const [vc] = await db.app<{ id: string }[]>`
        insert into callingagex.voice_calls (org_id, agent_id, purpose, to_number, from_number, status)
        values (${orgId}, ${agentId}, 'test', ${to}, '', 'queued') returning id`;
      const [hold] = await db.app<{ id: string }[]>`
        select callingagex.reserve_minutes(${orgId}, 3, 'voice_call', ${vc!.id}, ${'hold:vc:' + vc!.id}, interval '1 hour') as id`;
      await db.app`update callingagex.voice_calls set hold_id = ${hold!.id} where id = ${vc!.id}`;
      return vc!.id;
    };
    const ok = await newTest('+919800000041');
    expect(await placeTestCall(db.app, cfg(), ok, log)).toBe('placed');
    expect(await placeTestCall(db.app, cfg(), ok, log)).toBe('skipped'); // a retried job does nothing
    const placed = fake.callTo('+919800000041')!;
    expect(placed.machineDetectionUrl).toBeNull();
    const [v] =
      await db.app`select status, from_number from callingagex.voice_calls where id = ${ok}`;
    expect(v).toEqual({ status: 'ringing', from_number: '+918012345678' });
    await hangup(ok, 'completed', 40);
    await finalizeVoiceCall(db.app, null, ok, log);
    expect(await wallet(orgId)).toEqual({ available_minutes: 9, held_minutes: 0 });
    // Test calls are not campaign history.
    expect(await db.app`select 1 from callingagex.calls where org_id = ${orgId}`).toHaveLength(0);

    const bad = await newTest('+919800000042');
    const wrong = cfg({
      plivo: createPlivo({ authId: fake.authId, authToken: 'wrong', baseUrl: fake.url }),
    });
    expect(await placeTestCall(db.app, wrong, bad, log)).toBe('failed');
    const noEngine = await newTest('+919800000043');
    expect(await placeTestCall(db.app, null, noEngine, log)).toBe('failed');
    const failed = await db.app`select status, hangup_cause, finalized_at is not null as done
                                from callingagex.voice_calls where id in ${db.app([bad, noEngine])} order by hangup_cause`;
    expect(failed).toEqual([
      { status: 'failed', hangup_cause: 'dial_error_401', done: true },
      { status: 'failed', hangup_cause: 'engine_not_configured', done: true },
    ]);
    expect(await wallet(orgId)).toEqual({ available_minutes: 9, held_minutes: 0 });
    expect(await db.app`select * from callingagex.check_wallet_invariants()`).toEqual([]);
  });

  it('after a call: a short summary is written first, then the real cost is recorded with the billing', async () => {
    const { orgId } = await setup(['+919800000051'], 10);
    expect(await dialerTick(db.app, cfg(), log)).toBe(1);
    const [vc] = await db.app<
      { id: string }[]
    >`select id from callingagex.voice_calls where org_id = ${orgId}`;
    await hangup(vc!.id, 'completed', 70);
    await db.app`update callingagex.voice_calls
                 set usage = ${db.app.json({ model: 'claude-haiku-5-5', llm_input_tokens: 10000, llm_output_tokens: 500, stt_seconds: 60, tts_chars: 800 })},
                     outcome = ${db.app.json({ result: 'interested', answers: { budget: '50 lakh' } })}
                 where id = ${vc!.id}`;
    const seen: unknown[] = [];
    const summarizer = {
      summarize: async (input: unknown) => {
        seen.push(input);
        return {
          text: 'Interested in a 2BHK, budget 50 lakh.',
          model: 'claude-opus-5-5',
          input_tokens: 800,
          output_tokens: 40,
        };
      },
    };
    expect(await finalizeVoiceCall(db.app, null, vc!.id, log, { summarizer })).toBe('finalized');
    expect(seen[0]).toMatchObject({ outcome: 'interested', answers: { budget: '50 lakh' } });
    const [row] =
      await db.app`select summary, summary_state, cost_paise, cost_breakdown from callingagex.voice_calls where id = ${vc!.id}`;
    expect(row).toMatchObject({
      summary: 'Interested in a 2BHK, budget 50 lakh.',
      summary_state: 'done',
    });
    // 2 min telephony (120) + speech recognition (50) + speech (120) + model + summary, rounded up
    expect(row!.cost_breakdown).toMatchObject({
      billed_minutes: 2,
      telephony_paise: 120,
      stt_paise: 50,
      tts_paise: 120,
    });
    expect(row!.cost_paise).toBeGreaterThan(290);
    // Call history carries the summary; the ledger carries our real cost per billed minute.
    const [call] = await db.app`select summary from callingagex.calls where org_id = ${orgId}`;
    expect(call!.summary).toBe('Interested in a 2BHK, budget 50 lakh.');
    const [ledger] = await db.app<{ cost: string }[]>`
      select sum(cost_paise)::text as cost from callingagex.ledger_entries where org_id = ${orgId} and entry_type = 'usage'`;
    expect(Number(ledger!.cost)).toBe(2 * Math.ceil(row!.cost_paise / 2));

    // A failing summary never blocks billing.
    const other = await setup(['+919800000052'], 10);
    await dialerTick(db.app, cfg(), log);
    const [vc2] = await db.app<
      { id: string }[]
    >`select id from callingagex.voice_calls where org_id = ${other.orgId}`;
    await hangup(vc2!.id, 'completed', 30);
    const broken = {
      summarize: async () => {
        throw new Error('model unavailable');
      },
    };
    expect(await finalizeVoiceCall(db.app, null, vc2!.id, log, { summarizer: broken })).toBe(
      'finalized',
    );
    const [r2] =
      await db.app`select summary_state from callingagex.voice_calls where id = ${vc2!.id}`;
    expect(r2!.summary_state).toBe('failed');
    expect(await wallet(other.orgId)).toEqual({ available_minutes: 9, held_minutes: 0 });
  });
});
