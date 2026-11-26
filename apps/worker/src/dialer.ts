import { notify, withService, type Sql } from '@agex/db';
import { PlivoError, type PlivoClient } from '@agex/providers';
import { effectiveWindow, windowState } from '@agex/shared';
import { pausePlatform } from './agent-jobs';
import { completeFinishedCampaigns, setBlocked } from './engine';
import type { JobLogger } from './jobs';

/**
 * The dialer for our own voice engine: one phone call per campaign contact.
 *
 * Every second it places up to `cps` new calls (Plivo's calls-per-second limit), never more than
 * `maxConcurrent` calls live at once, taking campaigns in turn so one big campaign can't starve
 * the others. Before each call it re-checks every rule (calling window, do-not-call, opt-out,
 * frequency cap, same number already on a live call) and reserves the minutes (prepaid).
 */

export interface DialerConfig {
  plivo: PlivoClient;
  /** Our caller ID (a number rented on the account), E.164. */
  fromNumber: string;
  /** Public origin for Plivo callbacks, e.g. https://callingagex.armedias.com */
  publicBaseUrl: string;
  cps: number;
  maxConcurrent: number;
  /** Minutes before a calling window closes when no new calls start. */
  windowMarginMinutes?: number;
  now?: () => Date;
}

const ACTIVE = `('queued', 'dialing', 'ringing', 'in_progress')`;

interface RunningCampaign {
  id: string;
  org_id: string;
  agent_id: string;
  live_version_id: string | null;
  agent_status: string;
  window_start: string;
  window_end: string;
  days_of_week: number[];
  est_minutes_per_call: number;
  live_calls: number;
}

/** Places the next calls. Returns how many were placed. */
export async function dialerTick(sql: Sql, cfg: DialerConfig, log: JobLogger): Promise<number> {
  const [flags] = await sql<{ dispatch_paused: boolean }[]>`
    select dispatch_paused from callingagex.platform_flags where id = 1`;
  const campaigns = await sql<RunningCampaign[]>`
    select k.id, k.org_id, k.agent_id, a.live_version_id, a.status as agent_status,
           to_char(k.window_start, 'HH24:MI') as window_start, to_char(k.window_end, 'HH24:MI') as window_end,
           k.days_of_week, k.est_minutes_per_call,
           (select count(*)::int from callingagex.voice_calls v
             where v.campaign_id = k.id and v.status in ${sql.unsafe(ACTIVE)}) as live_calls
    from callingagex.campaigns k
    join callingagex.agents a on a.id = k.agent_id
    join callingagex.organizations o on o.id = k.org_id and o.status = 'active'
    where k.status = 'running'
    order by live_calls, k.started_at`;
  if (campaigns.length === 0) return 0;
  if (flags?.dispatch_paused) {
    for (const c of campaigns) await setBlocked(sql, c.id, 'platform_paused');
    return 0;
  }
  const [live] = await sql<{ n: number }[]>`
    select count(*)::int as n from callingagex.voice_calls where status in ${sql.unsafe(ACTIVE)}`;
  let budget = Math.min(cfg.cps, Math.max(0, cfg.maxConcurrent - live!.n));
  if (budget === 0) return 0;

  const [settings] = await sql<{ cap: number; start: string; end: string }[]>`
    select frequency_cap_24h as cap, to_char(hard_window_start, 'HH24:MI') as start,
           to_char(hard_window_end, 'HH24:MI') as end
    from callingagex.platform_settings where id = 1`;
  const now = cfg.now ? cfg.now() : new Date();
  const eligible: RunningCampaign[] = [];
  for (const c of campaigns) {
    if (!c.live_version_id || !['live', 'update_pending'].includes(c.agent_status)) {
      await setBlocked(sql, c.id, 'agent_not_live');
      continue;
    }
    const window = effectiveWindow(
      { start: c.window_start, end: c.window_end, days: c.days_of_week },
      { start: settings!.start, end: settings!.end },
    );
    const state = windowState(window, now, cfg.windowMarginMinutes ?? 10);
    if (!state.open || state.closingSoon) {
      await setBlocked(sql, c.id, 'outside_window');
      continue;
    }
    eligible.push(c);
  }

  let placed = 0;
  // Round-robin: one call per campaign per pass.
  while (budget > 0 && eligible.length > 0) {
    for (const c of [...eligible]) {
      if (budget === 0) break;
      const result = await dialNext(sql, cfg, c, settings!.cap, log);
      if (result === 'placed') {
        placed += 1;
        budget -= 1;
      } else if (result === 'none' || result === 'blocked' || result === 'deferred') {
        eligible.splice(eligible.indexOf(c), 1);
      } else if (result === 'stop') {
        return placed;
      }
    }
  }
  await completeFinishedCampaigns(sql);
  return placed;
}

/** Rings `to` through Plivo with our signed callback URLs; the call is marked ringing. */
export async function placeVoiceCall(
  sql: Sql,
  cfg: Pick<DialerConfig, 'plivo' | 'fromNumber' | 'publicBaseUrl'>,
  voiceCallId: string,
  to: string,
  timeLimitSeconds: number,
  machineDetection = true,
): Promise<void> {
  const base = cfg.publicBaseUrl.replace(/\/$/, '');
  const q = `vc=${voiceCallId}`;
  const { requestUuid } = await cfg.plivo.placeCall({
    from: cfg.fromNumber,
    to,
    answerUrl: `${base}/api/telephony/plivo/answer?${q}`,
    hangupUrl: `${base}/api/telephony/plivo/hangup?${q}`,
    ...(machineDetection
      ? {
          machineDetection: 'true' as const,
          machineDetectionUrl: `${base}/api/telephony/plivo/machine?${q}`,
        }
      : {}),
    ringTimeoutSeconds: 30,
    timeLimitSeconds,
  });
  await sql`update callingagex.voice_calls set request_uuid = ${requestUuid}, status = 'ringing',
              from_number = ${cfg.fromNumber}
            where id = ${voiceCallId} and status in ('queued', 'dialing')`;
}

/** skipped: this contact can't be called (state changed); deferred: try this campaign next second. */
type DialResult = 'placed' | 'skipped' | 'deferred' | 'none' | 'blocked' | 'stop';

async function dialNext(
  sql: Sql,
  cfg: DialerConfig,
  c: RunningCampaign,
  cap: number,
  log: JobLogger,
): Promise<DialResult> {
  const prepared = await withService(sql, async (tx) => {
    const [r] = await tx<{ id: string; phone_e164: string; contact_id: string | null }[]>`
      select id, phone_e164, contact_id from callingagex.campaign_recipients
      where campaign_id = ${c.id} and status = 'pending'
      order by id limit 1 for update skip locked`;
    if (!r) return 'none' as const;

    // Re-check every rule now, at the moment of calling.
    const [check] = await tx<{ reason: string | null }[]>`
      select case
        when exists (select 1 from callingagex.suppression_entries s
                      where s.phone_e164 = ${r.phone_e164} and (s.org_id = ${c.org_id} or s.org_id is null))
          or exists (select 1 from callingagex.contacts ct where ct.id = ${r.contact_id} and ct.opted_out_at is not null)
          then 'do_not_call'
        when (select count(*) from callingagex.voice_calls v
               where v.org_id = ${c.org_id} and v.to_number = ${r.phone_e164}
                 and v.created_at > now() - interval '24 hours'
                 and v.status not in ('failed', 'canceled')) >= ${cap}
          then 'frequency_cap'
        when exists (select 1 from callingagex.voice_calls v
                      where v.to_number = ${r.phone_e164} and v.org_id = ${c.org_id}
                        and v.status in ${tx.unsafe(ACTIVE)})
          then 'busy_elsewhere'
      end as reason`;
    if (check!.reason === 'busy_elsewhere') return 'deferred' as const; // already on a call: next second
    if (check!.reason) {
      await tx`update callingagex.campaign_recipients set status = 'skipped', skip_reason = ${check!.reason}, updated_at = now()
               where id = ${r.id}`;
      return 'skipped' as const;
    }

    const [vc] = await tx<{ id: string }[]>`
      insert into callingagex.voice_calls (org_id, agent_id, agent_version_id, campaign_id, recipient_id, purpose,
        to_number, from_number, status)
      values (${c.org_id}, ${c.agent_id}, ${c.live_version_id}, ${c.id}, ${r.id}, 'campaign',
              ${r.phone_e164}, ${cfg.fromNumber}, 'dialing')
      returning id`;
    // Prepaid: the minutes are reserved before the phone rings. Fails → no call.
    const [hold] = await tx<{ id: string }[]>`
      select callingagex.reserve_minutes(${c.org_id}, ${c.est_minutes_per_call}, 'voice_call', ${vc!.id},
                                         ${`hold:vc:${vc!.id}`}, interval '2 hours') as id`;
    await tx`update callingagex.voice_calls set hold_id = ${hold!.id} where id = ${vc!.id}`;
    await tx`update callingagex.campaign_recipients set status = 'dispatched', attempts = attempts + 1, updated_at = now()
             where id = ${r.id}`;
    return { voiceCallId: vc!.id, holdId: hold!.id, recipientId: r.id, to: r.phone_e164 };
  }).catch(async (err: { hint?: string }) => {
    if (err?.hint === 'insufficient_minutes' || err?.hint === 'org_suspended') {
      await setBlocked(sql, c.id, err.hint);
      return 'blocked' as const;
    }
    throw err;
  });
  if (typeof prepared === 'string') return prepared;
  await setBlocked(sql, c.id, null);

  try {
    await placeVoiceCall(sql, cfg, prepared.voiceCallId, prepared.to, 900);
    return 'placed';
  } catch (err) {
    const status = err instanceof PlivoError ? err.status : 0;
    // Throttled or temporary: put the contact back and try again shortly.
    const transient = status === 429 || status >= 500 || status === 0;
    await withService(sql, async (tx) => {
      await tx`update callingagex.voice_calls set status = 'failed', ended_at = now(),
               hangup_cause = ${`dial_error_${status || 'network'}`}, finalized_at = now()
               where id = ${prepared.voiceCallId}`;
      await tx`select callingagex.release_hold(${prepared.holdId})`;
      await tx`update callingagex.campaign_recipients
               set status = ${transient ? 'pending' : 'failed'}, updated_at = now()
               where id = ${prepared.recipientId}`;
    });
    if (
      status === 401 ||
      status === 402 ||
      (status === 403 && !(err as Error).message?.includes('Concurrency'))
    ) {
      // Bad credentials or no Plivo balance: stop everything until fixed.
      await pausePlatform(
        sql,
        status === 402 ? 'provider_pool_empty' : 'provider_auth_failed',
        log,
      );
      await notify(sql, {
        orgId: c.org_id,
        minRole: 'admin',
        type: 'campaign.platform_paused',
        title: 'Calling is paused for a moment',
        body: 'We are fixing a calling issue. Your campaign continues automatically.',
        severity: 'warning',
      }).catch(() => undefined);
      return 'stop';
    }
    log.error({ err, voiceCallId: prepared.voiceCallId }, 'could not place a call');
    return transient ? 'stop' : 'skipped';
  }
}
