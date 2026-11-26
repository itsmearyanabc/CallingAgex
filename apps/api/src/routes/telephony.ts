import { withService } from '@agex/db';
import { hangupXml, streamXml, verifyPlivoSignature, voiceStreamToken } from '@agex/providers';
import { JOBS } from '@agex/shared';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Services } from '../services';

/**
 * Plivo callbacks for calls we place. Every request is checked against Plivo's V3 signature
 * (which covers the full URL, so the `vc` call id in the query can't be forged), stored as
 * received, then applied. Plivo retries until it gets HTTP 200, so every handler is idempotent.
 */

const ACTIVE = ['queued', 'dialing', 'ringing', 'in_progress'];

/** Maps Plivo's hangup result to our call status. */
export function finalStatus(
  p: Record<string, string>,
  answered: boolean,
  machine: boolean,
): string {
  if (machine) return 'voicemail';
  if (answered) return 'completed';
  const cause = (p.HangupCause ?? '').toUpperCase();
  const status = (p.CallStatus ?? '').toLowerCase();
  if (status === 'busy' || cause.includes('BUSY')) return 'busy';
  if (
    status === 'no-answer' ||
    cause.includes('NO_ANSWER') ||
    cause.includes('NO_USER_RESPONSE') ||
    cause === 'CALL_REJECTED'
  )
    return 'no_answer';
  if (status === 'cancel' || cause.includes('CANCEL')) return 'canceled';
  return 'failed';
}

export const telephonyRoutes: FastifyPluginAsync<{ services: Services }> = async (
  app,
  { services },
) => {
  const { sql } = services;

  // Plivo posts application/x-www-form-urlencoded.
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (_req, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(String(body))));
    },
  );

  /** Signature check + event log. Returns the call id and params, or replies 403. */
  async function accept(request: FastifyRequest, reply: FastifyReply, event: string) {
    const t = services.telephony;
    if (!t) {
      await reply.status(404).send('Not configured');
      return null;
    }
    const params = (request.body ?? {}) as Record<string, string>;
    // The URL exactly as Plivo called it (behind nginx/Cloudflare): our public origin + path.
    const url = `${t.publicBaseUrl.replace(/\/$/, '')}${request.url}`;
    const ok = verifyPlivoSignature({
      method: 'POST',
      url,
      nonce: String(request.headers['x-plivo-signature-v3-nonce'] ?? ''),
      signature: String(request.headers['x-plivo-signature-v3'] ?? ''),
      authToken: t.plivoAuthToken,
      params,
    });
    if (!ok) {
      request.log.warn({ event }, 'plivo callback with a bad signature');
      await reply.status(403).send('Bad signature');
      return null;
    }
    const vc = z
      .string()
      .uuid()
      .safeParse((request.query as { vc?: string }).vc);
    const voiceCallId = vc.success ? vc.data : null;
    await withService(
      sql,
      (tx) => tx`
        insert into callingagex.telephony_events (provider, event, voice_call_id, call_uuid, payload)
        values ('plivo', ${event}, ${voiceCallId}, ${params.CallUUID ?? null}, ${tx.json(params)})`,
    );
    return { voiceCallId, params };
  }

  /** The person answered: connect the call to our voice gateway (or end it if it should not go on). */
  app.post('/plivo/answer', async (request, reply) => {
    const got = await accept(request, reply, 'answer');
    if (!got) return reply;
    const { voiceCallId, params } = got;
    const t = services.telephony!;
    const [vcall] = voiceCallId
      ? await withService(
          sql,
          (tx) => tx<
            { id: string; status: string; campaign_status: string | null; org_status: string }[]
          >`
            update callingagex.voice_calls v
               set status = case when v.status = any(${tx.array(ACTIVE)}::text[]) then 'in_progress' else v.status end,
                   call_uuid = coalesce(v.call_uuid, ${params.CallUUID ?? null}),
                   answered_at = coalesce(v.answered_at, now())
              from callingagex.organizations o
             where v.id = ${voiceCallId} and o.id = v.org_id
            returning v.id, v.status, o.status as org_status,
                      (select k.status from callingagex.campaigns k where k.id = v.campaign_id) as campaign_status`,
        )
      : [];
    reply.header('content-type', 'text/xml; charset=utf-8');
    const stopped =
      !vcall ||
      vcall.status !== 'in_progress' ||
      vcall.org_status !== 'active' ||
      (vcall.campaign_status !== null && !['running', 'scheduled'].includes(vcall.campaign_status));
    if (stopped) return hangupXml();
    const wss = `${t.voiceStreamUrl}?vc=${vcall.id}&t=${voiceStreamToken(t.streamSecret, vcall.id)}`;
    return streamXml({
      wssUrl: wss,
      statusCallbackUrl: `${t.publicBaseUrl.replace(/\/$/, '')}/api/telephony/plivo/stream?vc=${vcall.id}`,
      timeoutSeconds: 900,
    });
  });

  /** Voicemail / answering machine detected. */
  app.post('/plivo/machine', async (request, reply) => {
    const got = await accept(request, reply, 'machine');
    if (!got) return reply;
    if (got.voiceCallId && got.params.Machine === 'true') {
      await withService(
        sql,
        (tx) =>
          tx`update callingagex.voice_calls set machine_detected = true where id = ${got.voiceCallId}`,
      );
    }
    return 'ok';
  });

  /** Stream started / stopped / failed (diagnostics only; the event is already stored). */
  app.post('/plivo/stream', async (request, reply) => {
    const got = await accept(request, reply, 'stream');
    if (!got) return reply;
    return 'ok';
  });

  /** The call ended: record the result once, then let the worker settle minutes and save it. */
  app.post('/plivo/hangup', async (request, reply) => {
    const got = await accept(request, reply, 'hangup');
    if (!got) return reply;
    const { voiceCallId, params } = got;
    if (!voiceCallId) return 'ok';
    const ended = await withService(sql, async (tx) => {
      const [v] = await tx<
        { answered_at: Date | null; machine_detected: boolean; ended_at: Date | null }[]
      >`
        select answered_at, machine_detected, ended_at from callingagex.voice_calls where id = ${voiceCallId} for update`;
      if (!v || v.ended_at) return false; // unknown call, or a Plivo retry
      const duration = Number(params.Duration ?? 0) || 0;
      const answered = Boolean(v.answered_at) && duration > 0;
      await tx`
        update callingagex.voice_calls
           set status = ${finalStatus(params, answered, v.machine_detected)},
               call_uuid = coalesce(call_uuid, ${params.CallUUID ?? null}),
               ended_at = now(),
               duration_seconds = ${answered ? duration : 0},
               bill_duration_seconds = ${Number(params.BillDuration ?? params.Duration ?? 0) || 0},
               hangup_cause = ${(params.HangupCause ?? params.HangupCauseName ?? '').slice(0, 100) || null}
         where id = ${voiceCallId}`;
      return true;
    });
    if (ended) {
      await services.jobs.send(
        JOBS.voiceFinalize,
        { voiceCallId },
        { singletonKey: `finalize:${voiceCallId}` },
      );
    }
    return 'ok';
  });
};
