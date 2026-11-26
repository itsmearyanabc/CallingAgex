import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { withService } from '@agex/db';
import { startTestDatabase, type TestDatabase } from '@agex/db/testing';
import { voiceStreamToken } from '@agex/providers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { buildCallContext, buildSystemPrompt, fillVariables, openingLine } from './prompt';
import { createVoiceServer } from './server';
import { takeSentences } from './session';
import { createCallStore } from './store';
import { FakeStt, FakeTts, ScriptedBrain, type Step } from './test/fakes';

const SECRET = randomBytes(32).toString('hex');
const log = { info: () => undefined, warn: () => undefined, error: () => undefined };

const CONFIG = {
  display_name: 'Priya',
  use_case: 'lead_qualification',
  language: 'hinglish',
  voice_gender: 'female',
  agent_persona_name: 'Priya',
  company_name: 'Sunrise Homes',
  greeting: 'Namaste {{first_name}} ji, Sunrise Homes se Priya bol rahi hoon.',
  ai_disclosure: 'Main ek AI assistant hoon.',
  instructions: 'Ask about their flat enquiry and qualify the lead.',
  goals: ['Find out the timeline'],
  questions_to_ask: [
    { question: 'When do you plan to move?', field_key: 'timeline', type: 'text' },
  ],
  opt_out_line: 'Theek hai, hum aapko dobara call nahi karenge.',
  closing_line: 'Dhanyavaad, have a great day!',
};

let db: TestDatabase;
let orgId: string;
let agentId: string;
let versionId: string;
let url: string;
let stt: FakeStt;
let tts: FakeTts;
let script: Step[][] = [];
let lastBrain: ScriptedBrain | null = null;
let server: ReturnType<typeof createVoiceServer>['server'];

async function liveCall(phone = '+919876543210') {
  const [contact] = await db.app<{ id: string }[]>`
    insert into callingagex.contacts (org_id, phone_e164, name, attributes)
    values (${orgId}, ${phone}, 'Ravi Kumar', '{"city":"Pune","budget":"80 lakh"}'::jsonb)
    on conflict (org_id, phone_e164) where deleted_at is null do update set name = excluded.name returning id`;
  const [k] = await db.app<{ id: string }[]>`
    insert into callingagex.campaigns (org_id, agent_id, name, purpose, source_list_ids, created_by, status)
    values (${orgId}, ${agentId}, 'Test', 'service', '{}', ${orgId}, 'running') returning id`;
  const [r] = await db.app<{ id: string }[]>`
    insert into callingagex.campaign_recipients (org_id, campaign_id, contact_id, phone_e164, name, status)
    values (${orgId}, ${k!.id}, ${contact!.id}, ${phone}, 'Ravi Kumar', 'pending') returning id`;
  const [v] = await db.app<{ id: string }[]>`
    insert into callingagex.voice_calls (org_id, agent_id, agent_version_id, campaign_id, recipient_id, purpose, to_number, from_number, status, answered_at)
    values (${orgId}, ${agentId}, ${versionId}, ${k!.id}, ${r!.id}, 'campaign', ${phone}, '+918012345678', 'in_progress', now()) returning id`;
  return v!.id;
}

/** A simulated phone stream (what Plivo sends and receives). */
async function connect(vcId: string, token = voiceStreamToken(SECRET, vcId)) {
  const ws = new WebSocket(`${url}/voice/stream?vc=${vcId}&t=${token}`);
  const received: { event: string; name?: string; media?: { payload: string } }[] = [];
  let closed = false;
  ws.on('message', (d) => {
    const msg = JSON.parse(d.toString());
    received.push(msg);
    // Behave like the phone: report each checkpoint as played shortly after.
    if (msg.event === 'checkpoint') {
      setTimeout(
        () =>
          ws.readyState === 1 &&
          ws.send(JSON.stringify({ event: 'playedStream', name: msg.name, streamId: 's1' })),
        5,
      );
    }
  });
  ws.on('close', () => {
    closed = true;
  });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  ws.send(
    JSON.stringify({
      event: 'start',
      start: {
        callId: 'c1',
        streamId: 's1',
        mediaFormat: { encoding: 'audio/x-mulaw', sampleRate: 8000 },
      },
    }),
  );
  const audio = () =>
    received
      .filter((m) => m.event === 'playAudio')
      .map((m) => Buffer.from(m.media!.payload, 'base64').toString());
  return { ws, received, audio, isClosed: () => closed };
}

const until = async (cond: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
};

async function row(id: string) {
  const [r] =
    await db.app`select transcript, outcome, usage from callingagex.voice_calls where id = ${id}`;
  return r!;
}

beforeAll(async () => {
  db = await startTestDatabase();
  const owner = randomUUID();
  const [o] = await db.app<{ id: string }[]>`
    insert into callingagex.organizations (name, slug, created_by) values ('Voice', ${'v-' + randomUUID().slice(0, 8)}, ${owner}) returning id`;
  orgId = o!.id;
  const [a] = await db.app<{ id: string }[]>`
    insert into callingagex.agents (org_id, display_name, created_by) values (${orgId}, 'Priya', ${owner}) returning id`;
  agentId = a!.id;
  const [v] = await withService(
    db.app,
    (tx) => tx<{ id: string }[]>`
      insert into callingagex.agent_versions (agent_id, org_id, version_no, config, status, created_by)
      values (${agentId}, ${orgId}, 1, ${tx.json(CONFIG)}, 'live', ${owner}) returning id`,
  );
  versionId = v!.id;
  stt = new FakeStt();
  tts = new FakeTts();
  ({ server } = createVoiceServer({
    sql: db.app,
    streamSecret: SECRET,
    stt,
    tts,
    store: createCallStore(db.app),
    brainFor: () => (lastBrain = new ScriptedBrain(script)),
    log,
    idleMs: 150,
  }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);

afterAll(async () => {
  server?.close();
  await db?.stop();
});

describe('prompt', () => {
  it('fills contact variables and builds a phone-style system prompt', () => {
    expect(
      fillVariables('Hi {{first_name}}, about {{ budget }}{{missing}}', {
        first_name: 'Ravi',
        budget: '80 lakh',
      }),
    ).toBe('Hi Ravi, about 80 lakh');
    const prompt = buildSystemPrompt(CONFIG as never);
    expect(prompt).toContain('Sunrise Homes');
    expect(prompt).toContain('field_key "timeline"');
    expect(prompt).toContain('do_not_call');
    expect(prompt).not.toMatch(/plivo|sarvam|claude|anthropic/i);
    expect(openingLine(CONFIG as never, { first_name: 'Ravi' })).toBe(
      'Namaste Ravi ji, Sunrise Homes se Priya bol rahi hoon. Main ek AI assistant hoon.',
    );
    expect(buildCallContext({ name: 'Ravi', city: 'Pune' })).toContain('- city: Pune');
  });

  it('splits streamed text into sentences without breaking numbers', () => {
    expect(takeSentences('Great. The price is 3.5 lakh')).toEqual({
      sentences: ['Great.'],
      rest: 'The price is 3.5 lakh',
    });
    expect(takeSentences('ठीक है। आप कब आएँगे? ')).toEqual({
      sentences: ['ठीक है।', 'आप कब आएँगे?'],
      rest: '',
    });
    const long = `${'word '.repeat(20)}and then, ${'more '.repeat(20)}`;
    expect(takeSentences(long).sentences.length).toBe(1);
  });
});

describe('a live call', () => {
  it('rejects streams without a valid token', async () => {
    const vc = await liveCall('+919800000001');
    const ws = new WebSocket(`${url}/voice/stream?vc=${vc}&t=forged`);
    const code = await new Promise<number>((resolve) =>
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0)),
    );
    expect(code).toBe(403);
  });

  it('greets by name, answers, saves the answer and outcome, then hangs up after the goodbye', async () => {
    script = [
      [{ say: 'Bahut badhiya. Aap kab tak shift karna chahte hain? ' }],
      [
        { action: { type: 'save_answer', field_key: 'timeline', value: 'February' } },
        { action: { type: 'set_outcome', outcome: 'interested', notes: 'Wants a site visit' } },
        { say: 'Dhanyavaad, have a great day! ' },
        { action: { type: 'end_call', reason: 'goals done' } },
      ],
    ];
    const vc = await liveCall('+919800000002');
    const call = await connect(vc);
    // The opening line is spoken immediately, with the contact's first name.
    await until(() => call.audio().length >= 2);
    expect(call.audio()[0]).toBe(
      'Namaste Ravi ji, Sunrise Homes se Priya bol rahi hoon. Main ek AI assistant hoon.#1',
    );

    await until(() => stt.events !== null);
    stt.final('Haan, bataiye.');
    await until(() => call.audio().some((a) => a.startsWith('Aap kab tak')));
    expect(tts.spoken).toContain('Bahut badhiya.'); // first sentence went to speech before the reply was complete

    stt.final('February tak.');
    await until(() => call.isClosed(), 3000);
    expect(call.audio().some((a) => a.startsWith('Dhanyavaad'))).toBe(true);

    const r = await row(vc);
    expect(r.outcome).toMatchObject({
      answers: { timeline: 'February' },
      result: 'interested',
      notes: 'Wants a site visit',
      ended_by: 'agent ended the call',
    });
    // What the call used is recorded for its real cost (everything spoken went to speech).
    expect(r.usage.tts_chars).toBe(tts.spoken.join('').length);
    expect(r.usage.stt_seconds).toBeGreaterThanOrEqual(0);
    expect(r.transcript.map((t: { role: string }) => t.role)).toEqual([
      'agent',
      'caller',
      'agent',
      'caller',
      'agent',
    ]);
    expect(lastBrain!.agentLines[0]).toContain('Namaste Ravi ji');
  });

  it('stops talking at once when the caller interrupts (barge-in)', async () => {
    script = [
      [
        {
          say: 'Hamare paas teen tarah ke flats hain. Pehla 2BHK hai. Doosra 3BHK hai. ',
          delayMs: 15,
        },
        { waitForAbort: true },
      ],
      [{ say: 'Ji, boliye. ' }],
    ];
    const vc = await liveCall('+919800000003');
    const call = await connect(vc);
    await until(() => call.audio().length >= 2);
    stt.final('Kitne type ke flats hain?');
    await until(() => call.audio().some((a) => a.startsWith('Hamare paas')));
    stt.speechStart(); // the caller starts talking over the agent
    await until(() => call.received.some((m) => m.event === 'clearAudio'));
    await until(() => lastBrain!.aborted === 1); // the model's reply was cancelled
    stt.final('Ek minute, mera sawal hai.');
    await until(() => call.audio().some((a) => a.startsWith('Ji, boliye')));
    // Nothing from the cancelled reply plays after the interruption.
    const clearAt = call.received.findIndex((m) => m.event === 'clearAudio');
    const after = call.received
      .slice(clearAt)
      .filter((m) => m.event === 'playAudio')
      .map((m) => Buffer.from(m.media!.payload, 'base64').toString());
    expect(after.every((a) => a.startsWith('Ji, boliye'))).toBe(true);
    call.ws.close();
  });

  it('“don’t call me again” is honoured: added to the do-not-call list right away', async () => {
    script = [
      [
        { say: 'Theek hai, hum aapko dobara call nahi karenge. ' },
        {
          action: { type: 'set_outcome', outcome: 'do_not_call', notes: 'Asked not to be called' },
        },
        { action: { type: 'end_call', reason: 'opt out' } },
      ],
    ];
    const vc = await liveCall('+919800000004');
    const call = await connect(vc);
    await until(() => call.audio().length >= 2);
    stt.final('Mujhe dobara call mat karna.');
    await until(() => call.isClosed(), 3000);
    const dnc =
      await db.app`select reason, source from callingagex.suppression_entries where org_id = ${orgId} and phone_e164 = '+919800000004'`;
    expect(dnc).toEqual([{ reason: 'opt_out', source: 'call' }]);
    const [c] =
      await db.app`select opted_out_at from callingagex.contacts where org_id = ${orgId} and phone_e164 = '+919800000004'`;
    expect(c!.opted_out_at).toBeInstanceOf(Date);
  });

  it('asks “are you still there?” after silence, then says goodbye and hangs up', async () => {
    script = [];
    const vc = await liveCall('+919800000005');
    const call = await connect(vc);
    await until(() => call.isClosed(), 3000);
    const spoken = call.audio().filter((a) => a.endsWith('#1'));
    expect(spoken[1]).toContain('सुन पा रहे हैं');
    expect(spoken[2]).toContain('करूँगी'); // female voice: feminine verb form
    expect((await row(vc)).outcome).toMatchObject({ ended_by: 'no response' });
  });

  it('a call that is no longer live is refused', async () => {
    const vc = await liveCall('+919800000006');
    await db.app`update callingagex.voice_calls set status = 'completed' where id = ${vc}`;
    const ws = new WebSocket(`${url}/voice/stream?vc=${vc}&t=${voiceStreamToken(SECRET, vc)}`);
    const code = await new Promise<number>((resolve) => ws.on('close', (c) => resolve(c)));
    expect(code).toBe(1008);
  });
});
