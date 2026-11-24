import { createHmac } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { Sql } from '@agex/db';
import type { JobLogger } from './jobs';

/** Minutes to wait before attempt n+1 (after attempt n failed). 8 attempts over ~1.5 days. */
export const RETRY_MINUTES = [1, 5, 30, 120, 360, 720, 1440];
export const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;

/**
 * `CallingAgex-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`.
 * Receivers recompute it with their endpoint secret and reject old timestamps (> 5 min).
 */
export function signPayload(secret: string, body: string, timestamp: number): string {
  const v1 = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${v1}`;
}

function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith('::ffff:')) return isPrivateAddress(v6.slice(7));
  return (
    v6 === '::1' ||
    v6 === '::' ||
    v6.startsWith('fc') ||
    v6.startsWith('fd') ||
    v6.startsWith('fe80') ||
    v6.startsWith('ff')
  );
}

/** Refuses to deliver to our own network (SSRF protection). */
export async function assertPublicDestination(
  url: string,
  resolve: (host: string) => Promise<{ address: string }[]> = (host) => lookup(host, { all: true }),
): Promise<void> {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host }] : await resolve(host);
  if (addresses.length === 0 || addresses.some((a) => isPrivateAddress(a.address))) {
    throw new Error('Destination resolves to a private address');
  }
}

export interface DeliveryOptions {
  fetchImpl?: typeof fetch;
  /** Skip the private-address check (tests and local development only). */
  allowPrivate?: boolean;
  resolve?: (host: string) => Promise<{ address: string }[]>;
  now?: () => number;
}

interface Due {
  id: string;
  url: string;
  secret: string;
  payload: unknown;
  event_type: string;
  event_id: string;
  attempts: number;
}

/**
 * Sends due webhook deliveries. Each is leased for 2 minutes first so two workers never send
 * the same one at the same time. Returns the number attempted.
 */
export async function deliverWebhooks(
  sql: Sql,
  log: JobLogger,
  options: DeliveryOptions = {},
): Promise<number> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const due = await sql<Due[]>`
    update callingagex.webhook_deliveries d
       set next_attempt_at = now() + interval '2 minutes'
      from callingagex.webhook_endpoints e
     where d.id in (
             select id from callingagex.webhook_deliveries
             where status = 'pending' and next_attempt_at <= now()
             order by next_attempt_at limit 50 for update skip locked)
       and e.id = d.endpoint_id
    returning d.id, e.url, e.secret, d.payload, d.event_type, d.event_id, d.attempts`;

  for (const d of due) {
    const body = JSON.stringify(d.payload);
    const attempt = d.attempts + 1;
    let status: number | null = null;
    let error: string | null = null;
    try {
      if (!options.allowPrivate) await assertPublicDestination(d.url, options.resolve);
      const signature = signPayload(d.secret, body, Math.floor(now() / 1000));
      const res = await fetchImpl(d.url, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'Webhooks/1.0',
          'callingagex-event': d.event_type,
          'callingagex-delivery': d.id,
          'callingagex-signature': signature,
          // Brand-neutral copies, for white-label partners' documentation.
          'webhook-event': d.event_type,
          'webhook-delivery': d.id,
          'webhook-signature': signature,
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      status = res.status;
      if (res.status < 200 || res.status >= 300) error = `HTTP ${res.status}`;
    } catch (err) {
      error = err instanceof Error ? err.message.slice(0, 200) : 'Request failed';
    }

    if (!error) {
      await sql`
        update callingagex.webhook_deliveries
           set status = 'succeeded', attempts = ${attempt}, last_status = ${status},
               last_error = null, delivered_at = now()
         where id = ${d.id}`;
    } else if (attempt >= MAX_ATTEMPTS) {
      await sql`
        update callingagex.webhook_deliveries
           set status = 'failed', attempts = ${attempt}, last_status = ${status}, last_error = ${error}
         where id = ${d.id}`;
      log.info({ delivery: d.id, event: d.event_type }, 'webhook delivery gave up');
    } else {
      const wait = RETRY_MINUTES[attempt - 1]!;
      await sql`
        update callingagex.webhook_deliveries
           set attempts = ${attempt}, last_status = ${status}, last_error = ${error},
               next_attempt_at = now() + make_interval(mins => ${wait})
         where id = ${d.id}`;
    }
  }
  return due.length;
}
