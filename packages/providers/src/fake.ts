/**
 * Fake HumanAwaaz API for tests and local demos. Implements the 8 documented endpoints with the
 * same request/response shapes, plus controls to simulate outcomes, delays and errors.
 * Never used in production.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export interface FakeAgent {
  agent_id: string;
  name: string;
  state: 'draft' | 'live' | 'paused';
  language: 'english' | 'hindi' | 'hinglish';
  gender: 'female' | 'male';
  phone_number: string | null;
  created_at: string;
}

export interface FakeCall {
  call_id: string;
  agent_id: string;
  to_number: string;
  status: string;
  duration_seconds: number | null;
  created_at: string;
  summary: string | null;
  transcript: string | null;
  /** Hidden until this time (calls appear in the list only after they end). */
  visible_at: number;
}

export interface Outcome {
  status: 'answered' | 'no_answer' | 'busy' | 'failed' | string;
  durationSeconds?: number;
  summary?: string;
  transcript?: string;
}

interface FakeJob {
  agent_id: string;
  state: 'running' | 'done' | 'stopped' | 'error';
  total: number;
  dispatched: number;
  failed: number;
  started_at: string;
  finished_at: string | null;
  finish_at: number;
}

export interface FakeHumanAwaaz {
  url: string;
  apiKey: string;
  agents: Map<string, FakeAgent>;
  calls: FakeCall[];
  requests: { method: string; path: string }[];
  poolMinutes: number;
  /** How long after a call starts it shows up in the calls list. */
  callDelayMs: number;
  addAgent(agent: Partial<FakeAgent> & { agent_id?: string }): FakeAgent;
  /** Outcomes used for the next calls, in order; afterwards `defaultOutcome`. */
  queueOutcomes(...outcomes: Outcome[]): void;
  defaultOutcome: Outcome;
  /** The next request to `path` (prefix match) fails with this status/body. */
  failNext(pathPrefix: string, status: number, body?: unknown, times?: number): void;
  close(): Promise<void>;
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

export async function startFakeHumanAwaaz(
  options: { port?: number; apiKey?: string; callDelayMs?: number } = {},
): Promise<FakeHumanAwaaz> {
  const apiKey = options.apiKey ?? 'vk_fake_test';
  const outcomes: Outcome[] = [];
  const failures: { prefix: string; status: number; body: unknown; times: number }[] = [];
  const jobs = new Map<string, FakeJob>();

  const state: FakeHumanAwaaz = {
    url: '',
    apiKey,
    agents: new Map(),
    calls: [],
    requests: [],
    poolMinutes: 1_000_000,
    callDelayMs: options.callDelayMs ?? 0,
    defaultOutcome: {
      status: 'answered',
      durationSeconds: 75,
      summary: 'The customer confirmed interest and asked for a callback tomorrow.',
      transcript: 'Agent: Namaste! Is this a good time to talk?\nCustomer: Yes, go ahead.',
    },
    addAgent(agent) {
      const full: FakeAgent = {
        agent_id: agent.agent_id ?? `agt_${randomUUID().slice(0, 12)}`,
        name: agent.name ?? 'Fake agent',
        state: agent.state ?? 'live',
        language: agent.language ?? 'hinglish',
        gender: agent.gender ?? 'female',
        phone_number: agent.phone_number ?? '+918000000000',
        created_at: agent.created_at ?? new Date().toISOString(),
      };
      state.agents.set(full.agent_id, full);
      return full;
    },
    queueOutcomes(...items) {
      outcomes.push(...items);
    },
    failNext(prefix, status, body = { detail: 'Simulated failure' }, times = 1) {
      failures.push({ prefix, status, body, times });
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };

  const makeCall = (agentId: string, number: string): FakeCall => {
    const outcome = outcomes.shift() ?? state.defaultOutcome;
    const answered = outcome.status === 'answered';
    const duration = answered ? (outcome.durationSeconds ?? 60) : null;
    if (answered && duration)
      state.poolMinutes = Math.max(0, state.poolMinutes - Math.ceil(duration / 60));
    const call: FakeCall = {
      call_id: `call_${randomUUID().slice(0, 16)}`,
      agent_id: agentId,
      to_number: number,
      status: outcome.status,
      duration_seconds: duration,
      created_at: new Date().toISOString(),
      summary: answered ? (outcome.summary ?? null) : null,
      transcript: answered ? (outcome.transcript ?? null) : null,
      visible_at: Date.now() + state.callDelayMs,
    };
    state.calls.unshift(call);
    return call;
  };

  const jobView = (job: FakeJob | undefined) => {
    if (!job) return null;
    if (job.state === 'running' && Date.now() >= job.finish_at) {
      job.state = 'done';
      job.finished_at = new Date().toISOString();
    }
    const { finish_at: _ignored, ...view } = job;
    return view;
  };

  const publicCall = ({ visible_at: _v, ...rest }: FakeCall) => rest;

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://fake');
    const path = url.pathname;
    state.requests.push({ method: req.method ?? 'GET', path });

    const failure = failures.find((f) => path.startsWith(f.prefix));
    if (failure) {
      failure.times--;
      if (failure.times <= 0) failures.splice(failures.indexOf(failure), 1);
      return json(res, failure.status, failure.body);
    }
    if (req.headers.authorization !== `Bearer ${apiKey}`) {
      return json(res, 401, { detail: 'Invalid or missing API key' });
    }

    let m: RegExpMatchArray | null;
    if (req.method === 'GET' && path === '/rasen/agents') {
      return json(res, 200, { agents: [...state.agents.values()] });
    }
    if ((m = path.match(/^\/rasen\/agents\/([^/]+)$/)) && req.method === 'GET') {
      const agent = state.agents.get(decodeURIComponent(m[1]!));
      return agent ? json(res, 200, agent) : json(res, 404, { detail: 'Agent not found' });
    }
    if ((m = path.match(/^\/rasen\/agents\/([^/]+)\/test-call$/)) && req.method === 'POST') {
      const agent = state.agents.get(decodeURIComponent(m[1]!));
      if (!agent) return json(res, 404, { detail: 'Agent not found' });
      if (agent.state !== 'live')
        return json(res, 400, { detail: { code: 'agent_not_live', message: 'Agent is not live' } });
      if (state.poolMinutes <= 0)
        return json(res, 402, {
          detail: {
            code: 'no_minutes',
            message: "You're out of minutes. Recharge to keep calling.",
          },
        });
      const body = await readBody(req);
      if (typeof body.number !== 'string' || !/^\+[1-9]\d{6,14}$/.test(body.number)) {
        return json(res, 422, { detail: 'Invalid number' });
      }
      makeCall(agent.agent_id, body.number);
      return json(res, 200, {});
    }
    if ((m = path.match(/^\/rasen\/agents\/([^/]+)\/calls$/))) {
      const agentId = decodeURIComponent(m[1]!);
      const agent = state.agents.get(agentId);
      if (!agent) return json(res, 404, { detail: 'Agent not found' });
      if (req.method === 'POST') {
        if (state.poolMinutes <= 0)
          return json(res, 402, {
            detail: {
              code: 'no_minutes',
              message: "You're out of minutes. Recharge to keep calling.",
            },
          });
        const running = jobView(jobs.get(agentId));
        if (running && running.state === 'running') return json(res, 200, running);
        const body = await readBody(req);
        const numbers = Array.isArray(body.numbers) ? (body.numbers as string[]) : [];
        for (const n of numbers) makeCall(agentId, n);
        const job: FakeJob = {
          agent_id: agentId,
          state: 'running',
          total: numbers.length,
          dispatched: numbers.length,
          failed: 0,
          started_at: new Date().toISOString(),
          finished_at: null,
          finish_at: Date.now() + state.callDelayMs,
        };
        jobs.set(agentId, job);
        // Like the real API, a freshly accepted job is always reported as running.
        const { finish_at: _f, ...created } = job;
        return json(res, 200, created);
      }
      const days = Number(url.searchParams.get('days') ?? 30);
      const toNumber = url.searchParams.get('to_number');
      const offset = Number(url.searchParams.get('cursor') ?? 0);
      const since = Date.now() - days * 86_400_000;
      const all = state.calls.filter(
        (c) =>
          c.agent_id === agentId &&
          c.visible_at <= Date.now() &&
          new Date(c.created_at).getTime() >= since &&
          (!toNumber || c.to_number === toNumber),
      );
      const page = all.slice(offset, offset + 20);
      return json(res, 200, {
        calls: page.map(publicCall),
        next_cursor: offset + 20 < all.length ? String(offset + 20) : null,
      });
    }
    if ((m = path.match(/^\/rasen\/agents\/([^/]+)\/dispatch$/)) && req.method === 'GET') {
      return json(res, 200, { job: jobView(jobs.get(decodeURIComponent(m[1]!))) });
    }
    if ((m = path.match(/^\/rasen\/agents\/([^/]+)\/dispatch\/stop$/)) && req.method === 'POST') {
      const job = jobs.get(decodeURIComponent(m[1]!));
      if (job && jobView(job)?.state === 'running') {
        job.state = 'stopped';
        job.finished_at = new Date().toISOString();
      }
      return json(res, 200, { job: jobView(job) });
    }
    if ((m = path.match(/^\/rasen\/calls\/([^/]+)$/)) && req.method === 'GET') {
      const call = state.calls.find(
        (c) => c.call_id === decodeURIComponent(m![1]!) && c.visible_at <= Date.now(),
      );
      return call ? json(res, 200, publicCall(call)) : json(res, 404, { detail: 'Call not found' });
    }
    return json(res, 404, { detail: 'Not Found' });
  });

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const address = server.address();
  state.url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  return state;
}
