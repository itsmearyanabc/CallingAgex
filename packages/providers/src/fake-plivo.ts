/**
 * Plivo Voice API simulator for tests and local runs. Accepts calls like Plivo, and lets the test
 * (or a demo script) drive what happens next with real, signed callbacks:
 *   answer(): Plivo fetches answer_url and returns its XML
 *   machine(): voicemail detected, posted to machine_detection_url
 *   hangup(): call ended, posted to hangup_url
 * Never used in production.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { signPlivoRequest } from './plivo';

export interface FakePlivoCall {
  requestUuid: string;
  callUuid: string;
  from: string;
  to: string;
  answerUrl: string;
  hangupUrl: string;
  machineDetectionUrl: string | null;
  state: 'queued' | 'ringing' | 'in-progress' | 'completed' | 'canceled';
  answeredAt: Date | null;
  endedAt: Date | null;
  durationSeconds: number;
  hangupCause: string | null;
}

export interface FakePlivo {
  url: string;
  authId: string;
  authToken: string;
  calls: Map<string, FakePlivoCall>;
  /** Finds the call placed to a number (latest first). */
  callTo(to: string): FakePlivoCall | undefined;
  answer(requestUuid: string): Promise<{ status: number; body: string }>;
  machine(requestUuid: string): Promise<number>;
  hangup(
    requestUuid: string,
    options?: {
      durationSeconds?: number;
      cause?:
        'NORMAL_CLEARING' | 'NO_ANSWER' | 'USER_BUSY' | 'CALL_REJECTED' | 'UNALLOCATED_NUMBER';
    },
  ): Promise<number>;
  close(): Promise<void>;
}

async function postSigned(url: string, params: Record<string, string>, authToken: string) {
  const nonce = randomBytes(10).toString('hex');
  const signature = signPlivoRequest({ method: 'POST', url, nonce, authToken, params });
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-plivo-signature-v3': signature,
      'x-plivo-signature-v3-nonce': nonce,
    },
    body: new URLSearchParams(params).toString(),
  });
  return { status: res.status, body: await res.text() };
}

export async function startFakePlivo(): Promise<FakePlivo> {
  const authId = 'MAFAKE' + randomBytes(7).toString('hex').toUpperCase();
  const authToken = randomBytes(20).toString('hex');
  const calls = new Map<string, FakePlivoCall>();
  const expectedAuth = `Basic ${Buffer.from(`${authId}:${authToken}`).toString('base64')}`;

  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const send = (status: number, body?: unknown) => {
        res.statusCode = status;
        res.setHeader('content-type', 'application/json');
        res.end(body === undefined ? '' : JSON.stringify(body));
      };
      if (req.headers.authorization !== expectedAuth)
        return send(401, { error: 'authentication failed' });
      const prefix = `/v1/Account/${authId}`;
      const path = (req.url ?? '').startsWith(prefix) ? (req.url ?? '').slice(prefix.length) : '';
      const body = raw ? JSON.parse(raw) : {};
      let m: RegExpMatchArray | null;
      if (req.method === 'POST' && path === '/Call/') {
        if (!body.from || !body.to || !body.answer_url)
          return send(400, { error: 'from, to and answer_url are required' });
        const call: FakePlivoCall = {
          requestUuid: randomUUID(),
          callUuid: randomUUID(),
          from: String(body.from),
          to: String(body.to),
          answerUrl: body.answer_url,
          hangupUrl: body.hangup_url,
          machineDetectionUrl: body.machine_detection_url ?? null,
          state: 'ringing',
          answeredAt: null,
          endedAt: null,
          durationSeconds: 0,
          hangupCause: null,
        };
        calls.set(call.requestUuid, call);
        return send(201, {
          message: 'call fired',
          request_uuid: call.requestUuid,
          api_id: randomUUID(),
        });
      }
      if (req.method === 'GET' && (m = path.match(/^\/Call\/([^/]+)\/$/))) {
        const call = [...calls.values()].find((c) => c.callUuid === m![1]);
        if (!call) return send(404, { error: 'call not found' });
        return send(200, {
          call_uuid: call.callUuid,
          call_duration: call.durationSeconds,
          bill_duration: call.durationSeconds,
          total_amount: (Math.ceil(call.durationSeconds / 60) * 0.006).toFixed(5),
          hangup_cause_name: call.hangupCause
            ? call.hangupCause === 'NORMAL_CLEARING'
              ? 'Normal Hangup'
              : call.hangupCause
            : null,
          hangup_source: 'Callee',
          answer_time: call.answeredAt?.toISOString().replace('T', ' ').slice(0, 19) ?? null,
          end_time: call.endedAt?.toISOString().replace('T', ' ').slice(0, 19) ?? null,
        });
      }
      if (req.method === 'DELETE' && (m = path.match(/^\/Call\/([^/]+)\/$/))) {
        const call = [...calls.values()].find((c) => c.callUuid === m![1]);
        if (!call) return send(404, { error: 'call not found' });
        call.state = 'completed';
        return send(204);
      }
      if (req.method === 'DELETE' && (m = path.match(/^\/Request\/([^/]+)\/$/))) {
        const call = calls.get(m[1]!);
        if (!call) return send(404, { error: 'request not found' });
        call.state = 'canceled';
        return send(204);
      }
      return send(404, { error: 'not found' });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const get = (requestUuid: string) => {
    const call = calls.get(requestUuid);
    if (!call) throw new Error(`unknown request ${requestUuid}`);
    return call;
  };
  const base = (c: FakePlivoCall) => ({
    CallUUID: c.callUuid,
    RequestUUID: c.requestUuid,
    From: c.from,
    To: c.to,
    Direction: 'outbound',
  });

  return {
    url,
    authId,
    authToken,
    calls,
    callTo: (to) => [...calls.values()].reverse().find((c) => c.to === to.replace(/^\+/, '')),
    async answer(requestUuid) {
      const c = get(requestUuid);
      c.state = 'in-progress';
      c.answeredAt = new Date();
      return postSigned(
        c.answerUrl,
        { ...base(c), CallStatus: 'in-progress', Event: 'StartApp' },
        authToken,
      );
    },
    async machine(requestUuid) {
      const c = get(requestUuid);
      if (!c.machineDetectionUrl) throw new Error('machine detection was not requested');
      const r = await postSigned(
        c.machineDetectionUrl,
        { ...base(c), Machine: 'true', Event: 'MachineDetection', CallStatus: 'in-progress' },
        authToken,
      );
      return r.status;
    },
    async hangup(requestUuid, options = {}) {
      const c = get(requestUuid);
      const answered = c.state === 'in-progress';
      c.state = 'completed';
      c.endedAt = new Date();
      c.durationSeconds = answered ? (options.durationSeconds ?? 0) : 0;
      c.hangupCause = options.cause ?? (answered ? 'NORMAL_CLEARING' : 'NO_ANSWER');
      const r = await postSigned(
        c.hangupUrl,
        {
          ...base(c),
          Event: 'Hangup',
          CallStatus: answered ? 'completed' : c.hangupCause === 'USER_BUSY' ? 'busy' : 'no-answer',
          HangupCause: c.hangupCause,
          Duration: String(c.durationSeconds),
          BillDuration: String(c.durationSeconds),
        },
        authToken,
      );
      return r.status;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
