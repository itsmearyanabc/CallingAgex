import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { withService } from '@agex/db';
import { createPlivo, verifyVoiceStreamToken } from '@agex/providers';
import { startFakePlivo, type FakePlivo } from '@agex/providers/fake-plivo';
import { JOBS } from '@agex/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { finalStatus } from './routes/telephony';
import { startHarness, type Harness } from './test/harness';

const I = '/api/internal';
const SECRET = randomBytes(32).toString('hex');

let h: Harness;
let fake: FakePlivo;
let base: string;
let orgId: string;
let agentId: string;
const telephony = {
  plivoAuthToken: '',
  publicBaseUrl: '',
  voiceStreamUrl: 'wss://voice.test/voice/stream',
  streamSecret: SECRET,
};

async function newVoiceCall(to: string) {
  const [v] = await withService(
    h.db.app,
    (tx) => tx<{ id: string }[]>`
      insert into callingagex.voice_calls (org_id, agent_id, purpose, to_number, from_number, status)
      values (${orgId}, ${agentId}, 'test', ${to}, '+918012345678', 'dialing') returning id`,
  );
  const plivo = createPlivo({ authId: fake.authId, authToken: fake.authToken, baseUrl: fake.url });
  const { requestUuid } = await plivo.placeCall({
    from: '+918012345678',
    to,
    answerUrl: `${base}/api/telephony/plivo/answer?vc=${v!.id}`,
    hangupUrl: `${base}/api/telephony/plivo/hangup?vc=${v!.id}`,
    machineDetection: 'true',
    machineDetectionUrl: `${base}/api/telephony/plivo/machine?vc=${v!.id}`,
  });
  await withService(
    h.db.app,
    (tx) =>
      tx`update callingagex.voice_calls set request_uuid = ${requestUuid} where id = ${v!.id}`,
  );
  return { id: v!.id, requestUuid };
}

async function row(id: string) {
  const [r] = await withService(
    h.db.app,
    (tx) => tx`select * from callingagex.voice_calls where id = ${id}`,
  );
  return r!;
}

beforeAll(async () => {
  fake = await startFakePlivo();
  telephony.plivoAuthToken = fake.authToken;
  h = await startHarness({ telephony });
  await h.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(h.app.server.address() as AddressInfo).port}`;
  telephony.publicBaseUrl = base;
  const owner = h.authAdmin.add('owner@voice.test');
  orgId = (await h.call('POST', `${I}/orgs`, owner, { name: 'Voice Co' })).body.organization.id;
  const [a] = await withService(
    h.db.app,
    (tx) => tx<{ id: string }[]>`
      insert into callingagex.agents (org_id, display_name, created_by) values (${orgId}, 'Asha', ${owner.id}) returning id`,
  );
  agentId = a!.id;
}, 120_000);

afterAll(async () => {
  await h?.close();
  await fake?.close();
});

describe('Plivo callbacks', () => {
  it('answered call: connects to our voice gateway with a signed stream URL, then records the hangup once', async () => {
    const { id, requestUuid } = await newVoiceCall('+919876543210');
    const answer = await fake.answer(requestUuid);
    expect(answer.status).toBe(200);
    expect(answer.body).toContain('<Stream bidirectional="true"');
    const wss = /<Stream[^>]*>([^<]+)<\/Stream>/.exec(answer.body)![1]!.replace(/&amp;/g, '&');
    const u = new URL(wss);
    expect(u.searchParams.get('vc')).toBe(id);
    expect(verifyVoiceStreamToken(SECRET, id, u.searchParams.get('t')!)).toBe(true);
    expect(wss).not.toMatch(/plivo/i); // the audio path to our gateway never names the vendor
    expect((await row(id)).status).toBe('in_progress');

    expect(await fake.hangup(requestUuid, { durationSeconds: 95 })).toBe(200);
    // Plivo retries until it gets 200: a repeat changes nothing and queues nothing new.
    const jobsBefore = h.jobs.sent.length;
    expect(await fake.hangup(requestUuid, { durationSeconds: 95 })).toBe(200);
    expect(h.jobs.sent.length).toBe(jobsBefore);

    const r = await row(id);
    expect(r).toMatchObject({
      status: 'completed',
      duration_seconds: 95,
      bill_duration_seconds: 95,
    });
    expect(
      h.jobs.sent.filter((j) => j.name === JOBS.voiceFinalize).map((j) => j.data),
    ).toContainEqual({ voiceCallId: id });
    const events = await withService(
      h.db.app,
      (tx) =>
        tx`select event from callingagex.telephony_events where voice_call_id = ${id} order by id`,
    );
    expect(events.map((e) => e.event)).toEqual(['answer', 'hangup', 'hangup']);
  });

  it('unanswered, busy and voicemail calls get the right status and no talk time', async () => {
    const noAnswer = await newVoiceCall('+919800000001');
    await fake.hangup(noAnswer.requestUuid);
    expect(await row(noAnswer.id)).toMatchObject({ status: 'no_answer', duration_seconds: 0 });

    const busy = await newVoiceCall('+919800000002');
    await fake.hangup(busy.requestUuid, { cause: 'USER_BUSY' });
    expect((await row(busy.id)).status).toBe('busy');

    const vm = await newVoiceCall('+919800000003');
    await fake.answer(vm.requestUuid);
    expect(await fake.machine(vm.requestUuid)).toBe(200);
    await fake.hangup(vm.requestUuid, { durationSeconds: 20 });
    expect(await row(vm.id)).toMatchObject({ status: 'voicemail', machine_detected: true });
  });

  it('a stopped campaign or suspended account ends the call instead of connecting it', async () => {
    const c = await newVoiceCall('+919800000004');
    await withService(
      h.db.app,
      (tx) => tx`update callingagex.organizations set status = 'suspended' where id = ${orgId}`,
    );
    const answer = await fake.answer(c.requestUuid);
    expect(answer.body).toContain('<Hangup/>');
    expect(answer.body).not.toContain('<Stream');
    await withService(
      h.db.app,
      (tx) => tx`update callingagex.organizations set status = 'active' where id = ${orgId}`,
    );
  });

  it('forged or tampered callbacks are rejected and change nothing', async () => {
    const c = await newVoiceCall('+919800000005');
    const forged = await fetch(`${base}/api/telephony/plivo/hangup?vc=${c.id}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-plivo-signature-v3': 'AAAA',
        'x-plivo-signature-v3-nonce': '123',
      },
      body: 'CallUUID=x&Duration=3600&CallStatus=completed',
    });
    expect(forged.status).toBe(403);
    expect((await row(c.id)).status).toBe('dialing');
  });

  it('maps Plivo hangup causes', () => {
    expect(finalStatus({ CallStatus: 'busy' }, false, false)).toBe('busy');
    expect(finalStatus({ HangupCause: 'NO_ANSWER' }, false, false)).toBe('no_answer');
    expect(finalStatus({ HangupCause: 'UNALLOCATED_NUMBER' }, false, false)).toBe('failed');
    expect(finalStatus({}, true, false)).toBe('completed');
    expect(finalStatus({}, true, true)).toBe('voicemail');
  });
});
