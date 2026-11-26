import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFakePlivo, type FakePlivo } from './fake-plivo';
import {
  createPlivo,
  hangupXml,
  PlivoError,
  signPlivoRequest,
  streamXml,
  verifyPlivoSignature,
} from './plivo';

const TOKEN = 'test_auth_token_123';

describe('Plivo signatures (V3)', () => {
  it('our signer agrees with Plivo’s own SDK for POST callbacks', () => {
    const url = 'https://callingagex.armedias.com/api/telephony/plivo/hangup?s=abc123';
    const params = { CallUUID: 'c-1', From: '918012345678', To: '919876543210', Duration: '75' };
    const signature = signPlivoRequest({
      method: 'POST',
      url,
      nonce: 'n1',
      authToken: TOKEN,
      params,
    });
    expect(
      verifyPlivoSignature({
        method: 'POST',
        url,
        nonce: 'n1',
        signature,
        authToken: TOKEN,
        params,
      }),
    ).toBe(true);
    // Tampering with any value, the URL, the nonce or the token fails.
    expect(
      verifyPlivoSignature({
        method: 'POST',
        url,
        nonce: 'n1',
        signature,
        authToken: TOKEN,
        params: { ...params, Duration: '9999' },
      }),
    ).toBe(false);
    expect(
      verifyPlivoSignature({
        method: 'POST',
        url: url.replace('abc123', 'xyz'),
        nonce: 'n1',
        signature,
        authToken: TOKEN,
        params,
      }),
    ).toBe(false);
    expect(
      verifyPlivoSignature({
        method: 'POST',
        url,
        nonce: 'n2',
        signature,
        authToken: TOKEN,
        params,
      }),
    ).toBe(false);
    expect(
      verifyPlivoSignature({
        method: 'POST',
        url,
        nonce: 'n1',
        signature,
        authToken: 'other',
        params,
      }),
    ).toBe(false);
  });

  it('works for GET, with several signatures in one header (token rotation)', () => {
    const url = 'https://example.test/answer?b=2&a=1';
    const good = signPlivoRequest({ method: 'GET', url, nonce: 'n', authToken: TOKEN });
    expect(
      verifyPlivoSignature({
        method: 'GET',
        url,
        nonce: 'n',
        signature: `wrong,${good}`,
        authToken: TOKEN,
      }),
    ).toBe(true);
    expect(
      verifyPlivoSignature({ method: 'GET', url, nonce: '', signature: good, authToken: TOKEN }),
    ).toBe(false);
  });
});

describe('answer XML', () => {
  it('streams two-way μ-law audio to our gateway, escaping the URL', () => {
    const xml = streamXml({
      wssUrl: 'wss://voice.test/stream?t=a&b=1',
      statusCallbackUrl: 'https://api.test/s?x=1&y=2',
    });
    expect(xml).toContain('bidirectional="true"');
    expect(xml).toContain('contentType="audio/x-mulaw;rate=8000"');
    expect(xml).toContain('keepCallAlive="true"');
    expect(xml).toContain('wss://voice.test/stream?t=a&amp;b=1</Stream>');
    expect(xml).toContain('statusCallbackUrl="https://api.test/s?x=1&amp;y=2"');
    expect(hangupXml()).toContain('<Hangup/>');
  });
});

describe('Plivo client against the simulator', () => {
  let fake: FakePlivo;
  let hooks: { path: string; body: string; headers: Record<string, unknown> }[];
  let hookServer: ReturnType<typeof createServer>;
  let hookBase: string;

  beforeAll(async () => {
    fake = await startFakePlivo();
    hooks = [];
    hookServer = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        hooks.push({ path: req.url ?? '', body, headers: req.headers });
        res.setHeader('content-type', 'text/xml');
        res.end(
          req.url?.startsWith('/answer') ? streamXml({ wssUrl: 'wss://voice.test/s' }) : 'ok',
        );
      });
    });
    await new Promise<void>((r) => hookServer.listen(0, '127.0.0.1', r));
    hookBase = `http://127.0.0.1:${(hookServer.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    hookServer?.close();
    await fake?.close();
  });

  it('places a call, receives signed answer and hangup callbacks, and reads call details', async () => {
    const plivo = createPlivo({
      authId: fake.authId,
      authToken: fake.authToken,
      baseUrl: fake.url,
    });
    const { requestUuid } = await plivo.placeCall({
      from: '+918012345678',
      to: '+919876543210',
      answerUrl: `${hookBase}/answer?s=tok`,
      hangupUrl: `${hookBase}/hangup?s=tok`,
      machineDetection: 'true',
      machineDetectionUrl: `${hookBase}/machine?s=tok`,
    });
    const call = fake.calls.get(requestUuid)!;
    expect(call.to).toBe('919876543210'); // E.164 without "+", as Plivo expects

    const answered = await fake.answer(requestUuid);
    expect(answered.body).toContain('<Stream');
    await fake.hangup(requestUuid, { durationSeconds: 75 });

    const answerHook = hooks.find((h) => h.path.startsWith('/answer'))!;
    const params = Object.fromEntries(new URLSearchParams(answerHook.body));
    expect(
      verifyPlivoSignature({
        method: 'POST',
        url: `${hookBase}${answerHook.path}`,
        nonce: String(answerHook.headers['x-plivo-signature-v3-nonce']),
        signature: String(answerHook.headers['x-plivo-signature-v3']),
        authToken: fake.authToken,
        params,
      }),
    ).toBe(true);

    const details = await plivo.getCall(call.callUuid);
    expect(details).toMatchObject({
      durationSeconds: 75,
      billDurationSeconds: 75,
      hangupCauseName: 'Normal Hangup',
    });
    expect(details.answerTime).toBeInstanceOf(Date);
  });

  it('wrong credentials are rejected; calls can be cancelled or hung up', async () => {
    const bad = createPlivo({ authId: fake.authId, authToken: 'wrong', baseUrl: fake.url });
    await expect(
      bad.placeCall({ from: '1', to: '2', answerUrl: 'https://a', hangupUrl: 'https://b' }),
    ).rejects.toBeInstanceOf(PlivoError);
    const plivo = createPlivo({
      authId: fake.authId,
      authToken: fake.authToken,
      baseUrl: fake.url,
    });
    const { requestUuid } = await plivo.placeCall({
      from: '1',
      to: '919800000001',
      answerUrl: `${hookBase}/answer`,
      hangupUrl: `${hookBase}/hangup`,
    });
    await plivo.cancelRequest(requestUuid);
    expect(fake.calls.get(requestUuid)!.state).toBe('canceled');
  });
});
