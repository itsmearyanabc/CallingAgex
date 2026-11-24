import { ProviderError } from './errors';
import type {
  AgentState,
  CallStatus,
  Capabilities,
  DispatchSnapshot,
  DispatchState,
  ProviderAgent,
  ProviderCall,
  ProviderRequestLog,
  VoiceProvider,
} from './types';

/**
 * HumanAwaaz adapter. Wire format verified against their public API reference
 * (docs audit, ARCHITECTURE_PLAN.md §1). Base URL https://voiceapi.humanawaaz.com, Bearer key.
 *
 * Rules (design §4.5):
 * - GET requests retry on network errors, 429 and 5xx (backoff with jitter).
 * - POST requests are NEVER retried automatically; callers reconcile via GET instead.
 * - At most `maxConcurrent` requests in flight.
 */

export interface HumanAwaazOptions {
  apiKey: string | undefined;
  baseUrl?: string;
  fetch?: typeof fetch;
  getTimeoutMs?: number;
  postTimeoutMs?: number;
  /** Delays before GET retries; length = number of retries. */
  retryDelaysMs?: number[];
  maxConcurrent?: number;
  onRequest?: (entry: ProviderRequestLog) => void;
}

const DEFAULT_BASE = 'https://voiceapi.humanawaaz.com';

interface RawAgent {
  agent_id: string;
  name: string;
  state: string;
  language?: string | null;
  gender?: string | null;
  phone_number?: string | null;
  created_at?: string | null;
}
interface RawCall {
  call_id: string;
  agent_id: string;
  to_number: string;
  status: string;
  duration_seconds: number | null;
  created_at: string;
  summary: string | null;
  transcript: string | null;
}
interface RawJob {
  state: string;
  total: number;
  dispatched: number;
  failed: number;
  started_at: string | null;
  finished_at: string | null;
}

const CALL_STATUSES: CallStatus[] = ['answered', 'no_answer', 'busy', 'failed'];
const DISPATCH_STATES: DispatchState[] = ['running', 'done', 'stopped', 'error'];
const AGENT_STATES: AgentState[] = ['draft', 'live', 'paused'];

function toAgent(raw: RawAgent): ProviderAgent {
  return {
    externalId: raw.agent_id,
    name: raw.name,
    state: (AGENT_STATES as string[]).includes(raw.state) ? (raw.state as AgentState) : 'paused',
    language: raw.language ?? null,
    gender: raw.gender ?? null,
    phoneNumber: raw.phone_number ?? null,
    createdAt: raw.created_at ? new Date(raw.created_at) : null,
  };
}

function toCall(raw: RawCall): ProviderCall {
  return {
    externalId: raw.call_id,
    externalAgentId: raw.agent_id,
    toNumber: raw.to_number,
    status: (CALL_STATUSES as string[]).includes(raw.status)
      ? (raw.status as CallStatus)
      : 'failed',
    rawStatus: raw.status,
    durationSeconds: raw.duration_seconds ?? null,
    createdAt: new Date(raw.created_at),
    summary: raw.summary ?? null,
    transcript: raw.transcript ?? null,
  };
}

function toJob(raw: RawJob | null | undefined): DispatchSnapshot | null {
  if (!raw) return null;
  return {
    state: (DISPATCH_STATES as string[]).includes(raw.state)
      ? (raw.state as DispatchState)
      : 'error',
    total: raw.total,
    dispatched: raw.dispatched,
    failed: raw.failed,
    startedAt: raw.started_at ? new Date(raw.started_at) : null,
    finishedAt: raw.finished_at ? new Date(raw.finished_at) : null,
  };
}

class Semaphore {
  private active = 0;
  private queue: (() => void)[] = [];
  constructor(private readonly max: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>((resolve) => this.queue.push(resolve));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function createHumanAwaazProvider(options: HumanAwaazOptions): VoiceProvider {
  const base = (options.baseUrl ?? DEFAULT_BASE).replace(/\/$/, '');
  const doFetch = options.fetch ?? fetch;
  const getTimeout = options.getTimeoutMs ?? 20_000;
  const postTimeout = options.postTimeoutMs ?? 30_000;
  const retryDelays = options.retryDelaysMs ?? [500, 1500, 4000];
  const limiter = new Semaphore(options.maxConcurrent ?? 4);

  async function once(
    method: 'GET' | 'POST',
    path: string,
    pathTemplate: string,
    body?: unknown,
  ): Promise<unknown> {
    if (!options.apiKey) {
      throw new ProviderError('not_configured', 'Voice provider API key is not configured');
    }
    const started = Date.now();
    let status: number | null = null;
    let errorCode: string | null = null;
    try {
      const res = await doFetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(method === 'GET' ? getTimeout : postTimeout),
      });
      status = res.status;
      const text = await res.text();
      const json = text ? (JSON.parse(text) as unknown) : {};
      if (res.ok) return json;

      const detail = (json as { detail?: unknown }).detail;
      const providerCode =
        detail && typeof detail === 'object'
          ? String((detail as { code?: unknown }).code ?? '')
          : null;
      const message =
        typeof detail === 'string'
          ? detail
          : detail && typeof detail === 'object'
            ? String((detail as { message?: unknown }).message ?? `HTTP ${res.status}`)
            : `HTTP ${res.status}`;
      const retryAfter = Number(res.headers.get('retry-after'));
      const code =
        res.status === 401
          ? 'auth_failed'
          : res.status === 402
            ? 'pool_empty'
            : res.status === 404
              ? 'not_found'
              : res.status === 429
                ? 'rate_limited'
                : res.status >= 500
                  ? 'unavailable'
                  : 'rejected';
      errorCode = code;
      throw new ProviderError(
        code,
        message,
        res.status,
        providerCode || null,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : null,
      );
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      errorCode = 'unavailable';
      const reason = (err as Error).name === 'TimeoutError' ? 'timed out' : (err as Error).message;
      throw new ProviderError('unavailable', `Voice provider request failed: ${reason}`);
    } finally {
      options.onRequest?.({
        method,
        pathTemplate,
        statusCode: status,
        durationMs: Date.now() - started,
        errorCode,
        ...(Array.isArray((body as { numbers?: unknown[] })?.numbers)
          ? { numbersCount: (body as { numbers: unknown[] }).numbers.length }
          : {}),
      });
    }
  }

  async function get(path: string, pathTemplate: string): Promise<unknown> {
    return limiter.run(async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await once('GET', path, pathTemplate);
        } catch (err) {
          const e = err as ProviderError;
          if (!e.transient || attempt >= retryDelays.length) throw e;
          const delay = e.retryAfterMs ?? retryDelays[attempt]!;
          await sleep(delay * (0.75 + Math.random() * 0.5));
        }
      }
    });
  }

  const post = (path: string, pathTemplate: string, body: unknown) =>
    limiter.run(() => once('POST', path, pathTemplate, body));

  const enc = encodeURIComponent;

  return {
    code: 'humanawaaz',
    capabilities(): Capabilities {
      return {
        bulkDispatch: true,
        singleCall: true,
        perCallVariables: false,
        singleCallName: true,
        webhooks: false,
        transcripts: true,
        summaries: true,
        recordings: false,
        agentManagement: false,
        balanceQuery: false,
        oneJobPerAgent: true,
      };
    },
    async listAgents() {
      const res = (await get('/rasen/agents', '/rasen/agents')) as { agents: RawAgent[] };
      return (res.agents ?? []).map(toAgent);
    },
    async getAgent(id) {
      return toAgent((await get(`/rasen/agents/${enc(id)}`, '/rasen/agents/:id')) as RawAgent);
    },
    async placeTestCall(id, number, name) {
      await post(`/rasen/agents/${enc(id)}/test-call`, '/rasen/agents/:id/test-call', {
        number,
        ...(name ? { name } : {}),
      });
    },
    async startDispatch(id, numbers) {
      const job = toJob(
        (await post(`/rasen/agents/${enc(id)}/calls`, '/rasen/agents/:id/calls', {
          numbers,
        })) as RawJob,
      );
      if (!job) throw new ProviderError('unavailable', 'Empty dispatch response');
      return job;
    },
    async getDispatch(id) {
      const res = (await get(
        `/rasen/agents/${enc(id)}/dispatch`,
        '/rasen/agents/:id/dispatch',
      )) as {
        job: RawJob | null;
      };
      return toJob(res.job);
    },
    async stopDispatch(id) {
      const res = (await post(
        `/rasen/agents/${enc(id)}/dispatch/stop`,
        '/rasen/agents/:id/dispatch/stop',
        {},
      )) as { job: RawJob | null };
      return toJob(res.job);
    },
    async listCalls(id, opts = {}) {
      const params = new URLSearchParams();
      if (opts.days) params.set('days', String(opts.days));
      if (opts.toNumber) params.set('to_number', opts.toNumber);
      if (opts.cursor) params.set('cursor', opts.cursor);
      const qs = params.toString();
      const res = (await get(
        `/rasen/agents/${enc(id)}/calls${qs ? `?${qs}` : ''}`,
        '/rasen/agents/:id/calls',
      )) as { calls: RawCall[]; next_cursor: string | null };
      return { calls: (res.calls ?? []).map(toCall), nextCursor: res.next_cursor ?? null };
    },
    async getCall(callId) {
      return toCall((await get(`/rasen/calls/${enc(callId)}`, '/rasen/calls/:id')) as RawCall);
    },
  };
}
