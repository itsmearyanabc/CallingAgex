import { createHmac } from 'node:crypto';
import { validateV3Signature } from 'plivo';

/**
 * Plivo telephony (Voice API). Docs: https://www.plivo.com/docs/voice/api/calls
 * Plivo only dials and streams audio; the conversation runs in our own voice gateway.
 * Nothing here is ever shown to customers.
 */

export interface PlivoConfig {
  authId: string;
  authToken: string;
  /** Override for tests and the local simulator. */
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface PlaceCallInput {
  from: string;
  to: string;
  answerUrl: string;
  hangupUrl: string;
  /** "true" reports a machine to machineDetectionUrl; "hangup" also ends the call. */
  machineDetection?: 'true' | 'hangup';
  machineDetectionUrl?: string;
  machineDetectionTimeMs?: number;
  ringTimeoutSeconds?: number;
  timeLimitSeconds?: number;
  callerName?: string;
}

export interface PlivoCallDetails {
  callUuid: string;
  /** Seconds from answer to hangup (0 if never answered). */
  durationSeconds: number;
  billDurationSeconds: number;
  totalAmount: number | null;
  hangupCauseName: string | null;
  hangupCauseCode: number | null;
  hangupSource: string | null;
  answerTime: Date | null;
  endTime: Date | null;
}

export class PlivoError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'PlivoError';
  }
}

export interface PlivoClient {
  placeCall(input: PlaceCallInput): Promise<{ requestUuid: string }>;
  getCall(callUuid: string): Promise<PlivoCallDetails>;
  hangupCall(callUuid: string): Promise<void>;
  /** Cancels a call that was requested but not yet connected. */
  cancelRequest(requestUuid: string): Promise<void>;
}

export function createPlivo(config: PlivoConfig): PlivoClient {
  const base = `${(config.baseUrl ?? 'https://api.plivo.com').replace(/\/$/, '')}/v1/Account/${encodeURIComponent(config.authId)}`;
  const fetchImpl = config.fetchImpl ?? fetch;
  const auth = `Basic ${Buffer.from(`${config.authId}:${config.authToken}`).toString('base64')}`;

  async function call<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<T> {
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers: {
        authorization: auth,
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 204) return {} as T;
    const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string } & T;
    if (!res.ok) {
      throw new PlivoError(res.status, data.error ?? data.message ?? `Plivo HTTP ${res.status}`);
    }
    return data;
  }

  const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));
  const date = (v: unknown) =>
    typeof v === 'string' && v
      ? new Date(v.replace(' ', 'T') + (v.includes('+') ? '' : 'Z'))
      : null;

  return {
    async placeCall(input) {
      const res = await call<{ request_uuid: string | string[] }>('POST', '/Call/', {
        from: input.from.replace(/^\+/, ''),
        to: input.to.replace(/^\+/, ''),
        answer_url: input.answerUrl,
        answer_method: 'POST',
        hangup_url: input.hangupUrl,
        hangup_method: 'POST',
        ...(input.machineDetection
          ? {
              machine_detection: input.machineDetection,
              machine_detection_url: input.machineDetectionUrl,
              machine_detection_method: 'POST',
              machine_detection_time: input.machineDetectionTimeMs ?? 5000,
            }
          : {}),
        ring_timeout: input.ringTimeoutSeconds ?? 30,
        time_limit: input.timeLimitSeconds ?? 900,
        ...(input.callerName ? { caller_name: input.callerName } : {}),
      });
      const id = Array.isArray(res.request_uuid) ? res.request_uuid[0] : res.request_uuid;
      if (!id) throw new PlivoError(502, 'Plivo did not return a request id');
      return { requestUuid: id };
    },
    async getCall(callUuid) {
      const c = await call<Record<string, unknown>>(
        'GET',
        `/Call/${encodeURIComponent(callUuid)}/`,
      );
      return {
        callUuid,
        durationSeconds: Number(c.call_duration ?? 0),
        billDurationSeconds: Number(c.bill_duration ?? c.billed_duration ?? 0),
        totalAmount: num(c.total_amount),
        hangupCauseName: (c.hangup_cause_name as string) ?? null,
        hangupCauseCode: num(c.hangup_cause_code),
        hangupSource: (c.hangup_source as string) ?? null,
        answerTime: date(c.answer_time),
        endTime: date(c.end_time),
      };
    },
    async hangupCall(callUuid) {
      await call('DELETE', `/Call/${encodeURIComponent(callUuid)}/`);
    },
    async cancelRequest(requestUuid) {
      await call('DELETE', `/Request/${encodeURIComponent(requestUuid)}/`);
    },
  };
}

/**
 * Verifies a Plivo callback (X-Plivo-Signature-V3 + nonce) with Plivo's own SDK routine.
 * `url` must be the exact public URL Plivo called (scheme, host, path, query).
 */
export function verifyPlivoSignature(input: {
  method: 'GET' | 'POST';
  url: string;
  nonce: string;
  signature: string;
  authToken: string;
  params?: Record<string, string>;
}): boolean {
  if (!input.nonce || !input.signature) return false;
  try {
    return Boolean(
      validateV3Signature(
        input.method,
        input.url,
        input.nonce,
        input.authToken,
        input.signature,
        input.params ?? {},
      ).valueOf(),
    );
  } catch {
    return false;
  }
}

/** Produces the same V3 signature Plivo sends (used by the simulator and tests). */
export function signPlivoRequest(input: {
  method: 'GET' | 'POST';
  url: string;
  nonce: string;
  authToken: string;
  params?: Record<string, string>;
}): string {
  const u = new URL(input.url);
  const query = new Map<string, string[]>();
  u.searchParams.forEach((v, k) => query.set(k, [...(query.get(k) ?? []), v]));
  const params = input.params ?? {};
  if (input.method === 'GET') {
    for (const [k, v] of Object.entries(params)) query.set(k, [...(query.get(k) ?? []), v]);
  }
  const sortedQuery = [...query.keys()]
    .sort()
    .flatMap((k) =>
      query
        .get(k)!
        .sort()
        .map((v) => `${k}=${v}`),
    )
    .join('&');
  let base = `${u.protocol}//${u.host}${u.pathname}`;
  const hasBody = input.method === 'POST' && Object.keys(params).length > 0;
  if (sortedQuery.length > 0 || hasBody) base += `?${sortedQuery}`;
  if (sortedQuery.length > 0 && hasBody) base += '.';
  if (input.method === 'POST') {
    base += Object.keys(params)
      .sort()
      .map((k) => `${k}${params[k]}`)
      .join('');
  }
  return createHmac('sha256', input.authToken).update(`${base}.${input.nonce}`).digest('base64');
}

const xmlEscape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Answer XML: connect the answered call to our voice gateway with two-way μ-law audio. */
export function streamXml(input: {
  wssUrl: string;
  statusCallbackUrl?: string;
  timeoutSeconds?: number;
}): string {
  const attrs = [
    'bidirectional="true"',
    'keepCallAlive="true"',
    'audioTrack="inbound"',
    'contentType="audio/x-mulaw;rate=8000"',
    `streamTimeout="${input.timeoutSeconds ?? 900}"`,
    ...(input.statusCallbackUrl
      ? [`statusCallbackUrl="${xmlEscape(input.statusCallbackUrl)}"`, 'statusCallbackMethod="POST"']
      : []),
  ].join(' ');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Stream ${attrs}>${xmlEscape(input.wssUrl)}</Stream>\n</Response>`;
}

/** Ends a call politely (e.g. a call that should no longer go ahead). */
export function hangupXml(): string {
  return '<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Hangup/>\n</Response>';
}
