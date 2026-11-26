import { withService } from '@agex/db';
import { JOBS } from '@agex/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness, type TestUser } from './test/harness';

const I = '/api/internal';

let h: Harness;
let owner: TestUser;
let viewer: TestUser;
let stranger: TestUser;
let orgId: string;
let agentId: string;

const basics = {
  display_name: 'Priya',
  use_case: 'lead_qualification',
  language: 'hinglish',
  voice_gender: 'female',
} as const;
const complete = {
  ...basics,
  company_name: 'ABC Motors',
  greeting: 'Namaste! Kya main aapse car enquiry ke baare mein baat kar sakti hoon?',
  ai_disclosure: 'This is an automated AI assistant calling on behalf of ABC Motors.',
  instructions: 'Ask about budget and preferred model, then offer a showroom visit. Be polite.',
  goals: ['Book a showroom visit'],
  opt_out_line: 'Bilkul, hum aapko dobara call nahi karenge.',
};

const wallet = async () =>
  (
    await withService(
      h.db.app,
      (tx) => tx<{ available_minutes: number; held_minutes: number }[]>`
        select available_minutes, held_minutes from callingagex.wallets where org_id = ${orgId}`,
    )
  )[0]!;

beforeAll(async () => {
  h = await startHarness({
    telephony: {
      plivoAuthToken: 'x',
      publicBaseUrl: 'https://callingagex.example',
      voiceStreamUrl: 'wss://callingagex.example/voice/stream',
      streamSecret: 'secret',
    },
  });
  owner = h.authAdmin.add('owner@self.test');
  viewer = h.authAdmin.add('viewer@self.test');
  stranger = h.authAdmin.add('stranger@self.test');
  orgId = (await h.call('POST', `${I}/orgs`, owner, { name: 'Self Serve Co' })).body.organization
    .id;
  await h.call('POST', `${I}/orgs`, stranger, { name: 'Elsewhere' });
  const invite = await h.call('POST', `${I}/orgs/${orgId}/invitations`, owner, {
    email: viewer.email,
    role: 'viewer',
  });
  await h.call('POST', `${I}/invitations/accept`, viewer, {
    token: invite.body.invite_url.split('/').pop(),
  });
  await h.call('PATCH', `${I}/orgs/${orgId}/settings`, owner, {
    calling_window_start: '00:00',
    calling_window_end: '23:59',
  });
  agentId = (await h.call('POST', `${I}/orgs/${orgId}/agents`, owner, { config: basics })).body
    .agent.id;
}, 120_000);

afterAll(async () => {
  await h?.close();
});

describe('self-serve agents (own voice engine)', () => {
  it('the agent page says self-serve is on', async () => {
    const res = await h.call('GET', `${I}/orgs/${orgId}/agents/${agentId}`, owner);
    expect(res.body.self_serve).toBe(true);
    expect(res.body.voice_tests).toEqual([]);
  });

  it('test call: needs a greeting, a valid number and minutes; reserves minutes and queues the call', async () => {
    const url = `${I}/orgs/${orgId}/agents/${agentId}/voice-test`;
    expect(
      (await h.call('POST', url, owner, { to_number: '9876543210' })).body.error.message,
    ).toMatch(/greeting/);
    await h.call('PATCH', `${I}/orgs/${orgId}/agents/${agentId}/draft`, owner, {
      config: complete,
    });
    expect((await h.call('POST', url, owner, { to_number: '12345' })).status).toBe(400);
    expect((await h.call('POST', url, viewer, { to_number: '9876543210' })).status).toBe(403);
    // Prepaid: no minutes, no call.
    expect((await h.call('POST', url, owner, { to_number: '9876543210' })).status).toBe(402);

    await withService(
      h.db.app,
      (tx) =>
        tx`select callingagex.credit_minutes(${orgId}, 'grant', 20, 0, null, 'self-grant', 'grant_credit', 'system', null, 'test')`,
    );
    const res = await h.call('POST', url, owner, { to_number: '98765 43210', name: 'Ravi Kumar' });
    expect(res.status).toBe(201);
    const vcId = res.body.voice_call_id;
    expect(h.jobs.sent.at(-1)).toEqual({ name: JOBS.voiceTestCall, data: { voiceCallId: vcId } });
    expect(await wallet()).toEqual({ available_minutes: 17, held_minutes: 3 });
    const [vc] = await withService(
      h.db.app,
      (
        tx,
      ) => tx`select purpose, to_number, status, contact_vars, agent_version_id is not null as pinned
                 from callingagex.voice_calls where id = ${vcId}`,
    );
    expect(vc).toEqual({
      purpose: 'test',
      to_number: '+919876543210',
      status: 'queued',
      contact_vars: { name: 'Ravi Kumar', first_name: 'Ravi' },
      pinned: true,
    });

    // One at a time.
    expect(
      (await h.call('POST', url, owner, { to_number: '9876543211' })).body.error.message,
    ).toMatch(/already in progress/);

    // The page polls the live transcript.
    await withService(
      h.db.app,
      (tx) => tx`update callingagex.voice_calls set status = 'in_progress',
                   transcript = '[{"role":"agent","text":"Namaste!"}]'::jsonb where id = ${vcId}`,
    );
    const live = await h.call('GET', `${I}/orgs/${orgId}/voice-calls/${vcId}`, owner);
    expect(live.body.call).toMatchObject({
      status: 'in_progress',
      transcript: [{ role: 'agent', text: 'Namaste!' }],
    });
    expect((await h.call('GET', `${I}/orgs/${orgId}/voice-calls/${vcId}`, stranger)).status).toBe(
      404,
    );
    // Ended: the next test call may start.
    await withService(
      h.db.app,
      (tx) =>
        tx`update callingagex.voice_calls set status = 'completed', ended_at = now() where id = ${vcId}`,
    );
    const detail = await h.call('GET', `${I}/orgs/${orgId}/agents/${agentId}`, owner);
    expect(detail.body.voice_tests).toHaveLength(1);
  });

  it('does not call do-not-call numbers', async () => {
    await withService(
      h.db.app,
      (tx) => tx`insert into callingagex.suppression_entries (org_id, phone_e164, reason, source)
                 values (${orgId}, '+919811111111', 'opt_out', 'call')`,
    );
    const res = await h.call('POST', `${I}/orgs/${orgId}/agents/${agentId}/voice-test`, owner, {
      to_number: '9811111111',
    });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/do-not-call/);
  });

  it('publish: an incomplete draft is refused; a complete one goes live at once', async () => {
    const url = `${I}/orgs/${orgId}/agents/${agentId}/publish`;
    expect((await h.call('POST', url, viewer)).status).toBe(403);
    await h.call('PATCH', `${I}/orgs/${orgId}/agents/${agentId}/draft`, owner, {
      config: { ...complete, greeting: '' },
    });
    expect((await h.call('POST', url, owner)).status).toBe(400);
    await h.call('PATCH', `${I}/orgs/${orgId}/agents/${agentId}/draft`, owner, {
      config: complete,
    });

    const res = await h.call('POST', url, owner);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('live');
    const detail = (await h.call('GET', `${I}/orgs/${orgId}/agents/${agentId}`, owner)).body;
    expect(detail.draft_version_id).toBeNull();
    expect(detail.live_version_id).not.toBeNull();
    expect(detail.versions[0].status).toBe('live');
    // The old staff-setup flow is off while agents are self-serve.
    expect(
      (await h.call('POST', `${I}/orgs/${orgId}/agents/${agentId}/submit`, owner)).status,
    ).toBe(409);
    // Nothing more to publish until it is edited again.
    expect((await h.call('POST', url, owner)).status).toBe(409);

    // Editing a live agent and publishing again replaces the live version.
    await h.call('PATCH', `${I}/orgs/${orgId}/agents/${agentId}/draft`, owner, {
      config: { ...complete, goals: ['Book a test drive'] },
    });
    expect((await h.call('POST', url, owner)).body.status).toBe('live');
    const after = (await h.call('GET', `${I}/orgs/${orgId}/agents/${agentId}`, owner)).body;
    expect(after.agent.config.goals).toEqual(['Book a test drive']);
    expect(after.versions.map((v: { status: string }) => v.status)).toEqual(['live', 'superseded']);
  });

  it('without the voice engine, publish and voice tests are unavailable', async () => {
    const plain = await startHarness();
    try {
      const o = plain.authAdmin.add('o@plain.test');
      const org = (await plain.call('POST', `${I}/orgs`, o, { name: 'Plain' })).body.organization
        .id;
      const ag = (await plain.call('POST', `${I}/orgs/${org}/agents`, o, { config: complete })).body
        .agent.id;
      expect((await plain.call('POST', `${I}/orgs/${org}/agents/${ag}/publish`, o)).status).toBe(
        503,
      );
      expect((await plain.call('GET', `${I}/orgs/${org}/agents/${ag}`, o)).body.self_serve).toBe(
        false,
      );
    } finally {
      await plain.close();
    }
  }, 120_000);
});
