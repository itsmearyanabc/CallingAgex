/**
 * The calling engine (design DESIGN_STAGES_4-5 §5.4–5.7).
 *
 * One "lane" per voice agent, because the provider runs only one bulk job per agent. A lane
 * repeatedly: builds a small batch ("chunk") of recipients, reserves minutes for it, sends it,
 * polls the provider until the job ends, matches the resulting calls back to recipients, bills
 * answered minutes, and closes the chunk. Rules that prevent double dialing:
 *   - never send while a job is already running on the agent;
 *   - record sent_at *before* sending; after a lost response, reconcile via GET instead of resending;
 *   - before re-queueing an undialed number, look it up in the provider's call list.
 */
import { notify, withService, type Sql, type Tx } from '@agex/db';
import {
  billableMinutes,
  isProviderError,
  type ProviderCall,
  type VoiceProvider,
} from '@agex/providers';
import { CALL_STATUS_RANK, effectiveWindow, windowState } from '@agex/shared';
import { defaultAccount, pausePlatform } from './agent-jobs';
import type { JobLogger } from './jobs';

export interface EngineDeps {
  sql: Sql;
  provider: VoiceProvider;
  log: JobLogger;
  now?: () => Date;
  /** How long to keep matching calls after a job ends (normal / uncertain endings). */
  closeGraceMs?: { normal: number; uncertain: number };
  /** Don't start a batch this close to the window end. */
  windowMarginMinutes?: number;
}

interface LaneRow {
  provider_agent_id: string;
  org_id: string;
  active_chunk_id: string | null;
  consecutive_errors: number;
}
interface ProviderAgentRow {
  id: string;
  external_agent_id: string;
  agent_id: string | null;
  org_id: string | null;
  state: string | null;
  provider_account_id: string;
}
interface ChunkRow {
  id: string;
  org_id: string;
  campaign_id: string;
  status: string;
  numbers_count: number;
  hold_id: string | null;
  send_attempts: number;
  sent_at: Date | null;
  provider_state: string | null;
  short_done: boolean;
  stop_requested: boolean;
  close_deadline: Date | null;
}
interface CampaignRow {
  id: string;
  org_id: string;
  status: string;
  window_start: string;
  window_end: string;
  days_of_week: number[];
  est_minutes_per_call: number;
}

const nowOf = (deps: EngineDeps) => (deps.now ? deps.now() : new Date());

async function bump(
  sql: Sql,
  laneId: string,
  seconds: number,
  extra: { errors?: 'reset' | 'inc' } = {},
) {
  await sql`
    update callingagex.agent_lanes
       set next_action_at = now() + ${`${seconds} seconds`}::interval,
           consecutive_errors = ${extra.errors === 'inc' ? sql`consecutive_errors + 1` : extra.errors === 'reset' ? 0 : sql`consecutive_errors`},
           updated_at = now()
     where provider_agent_id = ${laneId}`;
}

export async function setBlocked(sql: Sql | Tx, campaignId: string, reason: string | null) {
  const changed = await sql<{ org_id: string; name: string }[]>`
    update callingagex.campaigns set blocked_reason = ${reason}
    where id = ${campaignId} and blocked_reason is distinct from ${reason}
    returning org_id, name`;
  const c = changed[0];
  if (c && reason === 'insufficient_minutes') {
    await notify(sql, {
      orgId: c.org_id,
      minRole: 'admin',
      type: 'campaign.paused_minutes',
      title: `“${c.name}” is waiting for minutes`,
      body: 'Buy minutes and the campaign continues automatically.',
      link: '/app/billing',
      severity: 'warning',
    });
  }
}

async function loadChunk(sql: Sql, id: string): Promise<ChunkRow | undefined> {
  const [row] = await sql<ChunkRow[]>`
    select id, org_id, campaign_id, status, numbers_count, hold_id, send_attempts, sent_at, provider_state,
           short_done, stop_requested, close_deadline
    from callingagex.dispatch_chunks where id = ${id}`;
  return row;
}

async function chunkNumbers(sql: Sql, chunkId: string): Promise<string[]> {
  const rows = await sql<{ phone_e164: string }[]>`
    select phone_e164 from callingagex.campaign_recipients where chunk_id = ${chunkId} and status in ('queued', 'dispatched')
    order by phone_e164`;
  return rows.map((r) => r.phone_e164);
}

/** Marks running campaigns finished once nobody is left to call. */
export async function completeFinishedCampaigns(sql: Sql) {
  const done = await sql<{ id: string; org_id: string; name: string }[]>`
    update callingagex.campaigns k set status = 'completed', completed_at = now(), blocked_reason = null
     where k.status = 'running'
       and not exists (select 1 from callingagex.campaign_recipients r
                        where r.campaign_id = k.id and r.status in ('pending', 'queued', 'dispatched'))
       and not exists (select 1 from callingagex.dispatch_chunks c
                        where c.campaign_id = k.id and c.status in ('prepared', 'sending', 'sent', 'provider_finished'))
    returning k.id, k.org_id, k.name`;
  for (const c of done) {
    await notify(sql, {
      orgId: c.org_id,
      minRole: 'member',
      type: 'campaign.completed',
      title: `“${c.name}” has finished`,
      link: `/app/campaigns/${c.id}`,
      severity: 'success',
    });
  }
}

// ---------------------------------------------------------------------------------- ingestion
/** Stores (or updates) one provider call, matches it to a recipient, and bills it. Idempotent. */
export async function ingestCall(
  deps: EngineDeps,
  pa: ProviderAgentRow,
  pc: ProviderCall,
): Promise<'skipped' | 'updated' | 'inserted'> {
  const { sql } = deps;
  if (!pa.org_id) return 'skipped';

  // Test calls are tracked by their own job.
  const [testCall] = await sql`
    select 1 from callingagex.test_calls
     where provider_call_id = ${pc.externalId}
        or (provider_agent_id = ${pa.id} and to_number = ${pc.toNumber} and status = 'sent'
            and sent_at - interval '60 seconds' <= ${pc.createdAt})`;
  if (testCall) return 'skipped';

  const [existing] = await sql<
    {
      id: string;
      duration_seconds: number | null;
      billing_state: string;
      transcript: string | null;
    }[]
  >`
    select id, duration_seconds, billing_state, transcript from callingagex.calls
    where provider_account_id = ${pa.provider_account_id} and provider_call_id = ${pc.externalId}`;
  if (existing) {
    const durationChanged = (existing.duration_seconds ?? null) !== (pc.durationSeconds ?? null);
    await sql`
      update callingagex.calls
         set summary = coalesce(${pc.summary}, summary),
             transcript = coalesce(${pc.transcript}, transcript),
             transcript_state = case when ${pc.transcript}::text is not null then 'available' else transcript_state end,
             billing_state = case when ${durationChanged} and billing_state = 'settled' then 'review' else billing_state end,
             billing_note = case when ${durationChanged} and billing_state = 'settled'
                                 then ${`Provider changed duration to ${pc.durationSeconds}s after billing`} else billing_note end
       where id = ${existing.id}`;
    return 'updated';
  }

  const account = await defaultAccount(sql);
  await withService(sql, async (tx) => {
    const [match] = await tx<
      {
        recipient_id: string;
        campaign_id: string;
        chunk_id: string;
        hold_id: string | null;
        hold_active: boolean;
        contact_id: string | null;
      }[]
    >`
      select r.id as recipient_id, r.campaign_id, ch.id as chunk_id, ch.hold_id,
             coalesce(h.status = 'active', false) as hold_active, r.contact_id
      from callingagex.dispatch_chunks ch
      join callingagex.campaign_recipients r on r.chunk_id = ch.id
      left join callingagex.credit_holds h on h.id = ch.hold_id
      where ch.provider_agent_id = ${pa.id} and r.phone_e164 = ${pc.toNumber}
        and ch.sent_at is not null and ch.sent_at - interval '60 seconds' <= ${pc.createdAt}
        and ch.sent_at > now() - interval '48 hours'
      order by ch.sent_at desc limit 1`;

    const billed = billableMinutes(pc);
    const answeredNoDuration = pc.status === 'answered' && billed === 0;
    const billingState = !match
      ? 'review'
      : answeredNoDuration
        ? 'review'
        : billed > 0
          ? 'settled'
          : 'not_billable';
    const [call] = await tx<{ id: string }[]>`
      insert into callingagex.calls (
        org_id, provider_account_id, provider_agent_id, agent_id, provider_call_id, origin, campaign_id,
        recipient_id, chunk_id, to_number, status, provider_status_raw, duration_seconds, billed_minutes,
        billing_state, billing_note, provider_created_at, summary, transcript, transcript_state, next_transcript_check)
      values (
        ${pa.org_id}, ${pa.provider_account_id}, ${pa.id}, ${pa.agent_id}, ${pc.externalId},
        ${match ? 'campaign' : 'orphan'}, ${match?.campaign_id ?? null}, ${match?.recipient_id ?? null},
        ${match?.chunk_id ?? null}, ${pc.toNumber}, ${pc.status}, ${pc.rawStatus}, ${pc.durationSeconds},
        ${billingState === 'settled' ? billed : 0}, ${billingState},
        ${!match ? 'Call was not started by a Calling Agex campaign' : answeredNoDuration ? 'Answered with no duration' : null},
        ${pc.createdAt}, ${pc.summary}, ${pc.transcript},
        ${pc.transcript ? 'available' : pc.status === 'answered' ? 'pending' : 'none'},
        ${pc.status === 'answered' && !pc.transcript ? tx`now() + interval '1 minute'` : null})
      on conflict (provider_account_id, provider_call_id) do nothing
      returning id`;
    if (!call) return; // a concurrent ingest stored it first

    if (match && billingState === 'settled') {
      await tx`select callingagex.settle_usage(${pa.org_id}, ${match.hold_active ? match.hold_id : null}, ${call.id},
                                              ${billed}, ${account.cost}, ${`usage:${call.id}`})`;
    }
    if (match) {
      const [recipient] = await tx<{ status: string; best_call_id: string | null }[]>`
        select status, best_call_id from callingagex.campaign_recipients where id = ${match.recipient_id} for update`;
      const currentRank = CALL_STATUS_RANK[recipient!.status] ?? 0;
      if (!recipient!.best_call_id || (CALL_STATUS_RANK[pc.status] ?? 0) > currentRank) {
        await tx`update callingagex.campaign_recipients
                 set status = ${pc.status}, best_call_id = ${call.id}, updated_at = now()
                 where id = ${match.recipient_id}`;
      }
      if (match.contact_id) {
        await tx`update callingagex.contacts
                 set last_call_status = ${pc.status}, last_called_at = ${pc.createdAt}, call_count = call_count + 1
                 where id = ${match.contact_id}`;
      }
    }
  });
  return 'inserted';
}

/** Reads the agent's recent calls (newest first) until `since`, ingesting each. */
export async function ingestAgentCalls(
  deps: EngineDeps,
  pa: ProviderAgentRow,
  since: Date,
  toNumber?: string,
) {
  let cursor: string | undefined;
  let count = 0;
  for (let page = 0; page < 50; page++) {
    const { calls, nextCursor } = await deps.provider.listCalls(pa.external_agent_id, {
      days: 2,
      ...(toNumber ? { toNumber } : {}),
      ...(cursor ? { cursor } : {}),
    });
    for (const call of calls) {
      if (call.createdAt < since) return count;
      if ((await ingestCall(deps, pa, call)) === 'inserted') count++;
    }
    if (!nextCursor) break;
    cursor = nextCursor;
  }
  return count;
}

// ---------------------------------------------------------------------------------- chunks
async function releaseChunk(
  sql: Sql,
  chunk: ChunkRow,
  status: 'canceled' | 'send_failed',
  errorCode: string | null,
  recipientAttemptsInc: boolean,
) {
  await withService(sql, async (tx) => {
    if (chunk.hold_id) await tx`select callingagex.release_hold(${chunk.hold_id})`;
    const [campaign] = await tx<
      { status: string }[]
    >`select status from callingagex.campaigns where id = ${chunk.campaign_id}`;
    const stopped = campaign?.status === 'stopped';
    await tx`
      update callingagex.campaign_recipients
         set status = case when ${stopped} then 'canceled'
                           when ${recipientAttemptsInc} and attempts >= 1 then 'failed'
                           else 'pending' end,
             skip_reason = case when not ${stopped} and ${recipientAttemptsInc} and attempts >= 1 then 'provider_rejected' else skip_reason end,
             attempts = attempts + ${recipientAttemptsInc ? 1 : 0},
             updated_at = now()
       where chunk_id = ${chunk.id} and status in ('queued', 'dispatched')`;
    await tx`update callingagex.dispatch_chunks set status = ${status}, error_code = ${errorCode}, closed_at = now() where id = ${chunk.id}`;
    await tx`update callingagex.agent_lanes set active_chunk_id = null where active_chunk_id = ${chunk.id}`;
  });
}

async function sendChunk(
  deps: EngineDeps,
  lane: LaneRow,
  pa: ProviderAgentRow,
  chunk: ChunkRow,
): Promise<void> {
  const { sql, provider, log } = deps;
  if (chunk.stop_requested) {
    await releaseChunk(sql, chunk, 'canceled', 'stopped_before_send', false);
    return bump(sql, lane.provider_agent_id, 0);
  }
  const running = await provider.getDispatch(pa.external_agent_id);
  if (running?.state === 'running') {
    await setBlocked(sql, chunk.campaign_id, 'agent_busy');
    return bump(sql, lane.provider_agent_id, 30);
  }
  const numbers = await chunkNumbers(sql, chunk.id);
  if (numbers.length === 0) {
    await releaseChunk(sql, chunk, 'canceled', 'empty', false);
    return bump(sql, lane.provider_agent_id, 0);
  }
  const [stamped] = await sql<{ sent_at: Date }[]>`
    update callingagex.dispatch_chunks set status = 'sending', sent_at = now(), send_attempts = send_attempts + 1
    where id = ${chunk.id} returning sent_at`;
  const sentAt = stamped!.sent_at;

  const accept = async () => {
    await withService(sql, async (tx) => {
      await tx`update callingagex.dispatch_chunks set status = 'sent', provider_state = 'running' where id = ${chunk.id}`;
      await tx`update callingagex.campaign_recipients set status = 'dispatched', updated_at = now()
               where chunk_id = ${chunk.id} and status = 'queued'`;
      await setBlocked(tx, chunk.campaign_id, null);
    });
    await bump(sql, lane.provider_agent_id, 10, { errors: 'reset' });
  };
  const isOurs = (job: { state: string; total: number; startedAt: Date | null } | null) =>
    Boolean(
      job &&
      job.state === 'running' &&
      job.total === numbers.length &&
      job.startedAt &&
      job.startedAt.getTime() >= sentAt.getTime() - 5000,
    );

  try {
    const job = await provider.startDispatch(pa.external_agent_id, numbers);
    if (isOurs(job)) return accept();
    // The provider returned someone else's running job: ours was not accepted.
    await sql`update callingagex.dispatch_chunks set status = 'prepared' where id = ${chunk.id}`;
    await setBlocked(sql, chunk.campaign_id, 'agent_busy');
    return bump(sql, lane.provider_agent_id, 30);
  } catch (err) {
    const code = isProviderError(err) ? err.code : 'unknown';
    if (code === 'pool_empty' || code === 'auth_failed') {
      await pausePlatform(
        sql,
        code === 'pool_empty' ? 'provider_pool_empty' : 'provider_auth_failed',
        log,
      );
      await releaseChunk(sql, chunk, 'canceled', code, false);
      return bump(sql, lane.provider_agent_id, 60);
    }
    if (code === 'unavailable' || code === 'rate_limited' || code === 'unknown') {
      // The request may have reached the provider. Check before trying again.
      const job = await provider.getDispatch(pa.external_agent_id).catch(() => null);
      if (isOurs(job)) return accept();
      if (chunk.send_attempts + 1 >= 3) {
        await releaseChunk(sql, chunk, 'send_failed', code, true);
        return bump(sql, lane.provider_agent_id, 60, { errors: 'inc' });
      }
      await sql`update callingagex.dispatch_chunks set status = 'prepared' where id = ${chunk.id}`;
      return bump(sql, lane.provider_agent_id, 30 * (chunk.send_attempts + 1), { errors: 'inc' });
    }
    log.error({ chunkId: chunk.id, code }, 'provider rejected a call batch');
    await releaseChunk(sql, chunk, 'send_failed', code, true);
    return bump(sql, lane.provider_agent_id, 30, { errors: 'inc' });
  }
}

async function pollChunk(
  deps: EngineDeps,
  lane: LaneRow,
  pa: ProviderAgentRow,
  chunk: ChunkRow,
): Promise<void> {
  const { sql, provider } = deps;
  const grace = deps.closeGraceMs ?? { normal: 3 * 60_000, uncertain: 15 * 60_000 };
  const snap = await provider.getDispatch(pa.external_agent_id);
  await ingestAgentCalls(deps, pa, new Date(chunk.sent_at!.getTime() - 60_000));

  const [campaign] = await sql<CampaignRow[]>`
    select id, org_id, status, to_char(window_start, 'HH24:MI') as window_start, to_char(window_end, 'HH24:MI') as window_end,
           days_of_week, est_minutes_per_call
    from callingagex.campaigns where id = ${chunk.campaign_id}`;

  if (snap?.state === 'running') {
    await sql`update callingagex.dispatch_chunks
              set provider_state = 'running', provider_total = ${snap.total}, provider_dispatched = ${snap.dispatched},
                  provider_failed = ${snap.failed}
              where id = ${chunk.id}`;
    // Reasons to stop the job early. Calls already in progress always finish.
    const [platform] = await sql<{ start: string; end: string }[]>`
      select to_char(hard_window_start, 'HH24:MI') as start, to_char(hard_window_end, 'HH24:MI') as end
      from callingagex.platform_settings where id = 1`;
    const window = effectiveWindow(
      { start: campaign!.window_start, end: campaign!.window_end, days: campaign!.days_of_week },
      platform!,
    );
    const [wallet] = await sql<{ available: number; hold_left: number }[]>`
      select w.available_minutes as available,
             coalesce((select minutes_remaining from callingagex.credit_holds where id = ${chunk.hold_id}), 0) as hold_left
      from callingagex.wallets w where w.org_id = ${chunk.org_id}`;
    let stopReason: string | null = null;
    if (chunk.stop_requested) stopReason = 'requested';
    else if (!windowState(window, nowOf(deps)).open) stopReason = 'outside_window';
    else if (wallet!.available <= 0 && wallet!.hold_left <= 0) stopReason = 'insufficient_minutes';
    if (stopReason) {
      await provider.stopDispatch(pa.external_agent_id);
      await sql`update callingagex.dispatch_chunks set stop_requested = true where id = ${chunk.id}`;
      if (stopReason !== 'requested') await setBlocked(sql, chunk.campaign_id, stopReason);
    }
    return bump(sql, lane.provider_agent_id, 10);
  }

  // Job finished (or no job visible). Wait a little for late call records, then close.
  if (chunk.status === 'sent') {
    const state = snap?.state ?? 'done';
    const shortDone = state === 'done' && snap ? snap.dispatched + snap.failed < snap.total : false;
    const uncertain = shortDone || state !== 'done' || chunk.stop_requested;
    await sql`update callingagex.dispatch_chunks
              set status = 'provider_finished', provider_state = ${state}, short_done = ${shortDone},
                  provider_dispatched = ${snap?.dispatched ?? null}, provider_failed = ${snap?.failed ?? null},
                  close_deadline = now() + ${`${uncertain ? grace.uncertain : grace.normal} milliseconds`}::interval
              where id = ${chunk.id}`;
    chunk = (await loadChunk(sql, chunk.id))!;
  }
  const [open] = await sql<{ n: number }[]>`
    select count(*)::int as n from callingagex.campaign_recipients where chunk_id = ${chunk.id} and status = 'dispatched'`;
  if (open!.n === 0 || (chunk.close_deadline && chunk.close_deadline.getTime() <= Date.now())) {
    return closeChunk(deps, lane, pa, chunk);
  }
  return bump(sql, lane.provider_agent_id, 10);
}

async function closeChunk(
  deps: EngineDeps,
  lane: LaneRow,
  pa: ProviderAgentRow,
  chunk: ChunkRow,
): Promise<void> {
  const { sql, log } = deps;
  const leftovers = await sql<{ id: string; phone_e164: string }[]>`
    select id, phone_e164 from callingagex.campaign_recipients where chunk_id = ${chunk.id} and status = 'dispatched'`;
  const cleanFinish = chunk.provider_state === 'done' && !chunk.short_done && !chunk.stop_requested;
  for (const r of leftovers) {
    if (cleanFinish) {
      await sql`update callingagex.campaign_recipients set status = 'no_result', updated_at = now() where id = ${r.id}`;
      continue;
    }
    // Uncertain ending: only re-queue a number after confirming it was never called.
    await ingestAgentCalls(deps, pa, new Date(chunk.sent_at!.getTime() - 60_000), r.phone_e164);
    const [after] = await sql<
      { status: string }[]
    >`select status from callingagex.campaign_recipients where id = ${r.id}`;
    if (after?.status === 'dispatched') {
      const [campaign] = await sql<
        { status: string }[]
      >`select status from callingagex.campaigns where id = ${chunk.campaign_id}`;
      await sql`update callingagex.campaign_recipients
                set status = ${campaign?.status === 'stopped' ? 'canceled' : 'pending'},
                    attempts = attempts + ${chunk.provider_state === 'error' ? 1 : 0}, updated_at = now()
                where id = ${r.id}`;
    }
  }
  await withService(sql, async (tx) => {
    if (chunk.hold_id) await tx`select callingagex.release_hold(${chunk.hold_id})`;
    await tx`update callingagex.dispatch_chunks set status = 'closed', closed_at = now() where id = ${chunk.id}`;
    await tx`update callingagex.agent_lanes set active_chunk_id = null where active_chunk_id = ${chunk.id}`;
  });
  if (chunk.short_done) {
    // The provider ended the job early without dialing everyone: most likely our pool ran out.
    await pausePlatform(sql, 'provider_job_ended_early', log);
  }
  await completeFinishedCampaigns(sql);
  return bump(sql, lane.provider_agent_id, 0);
}

// ---------------------------------------------------------------------------------- building
/** Picks the next campaign for this lane and builds a reserved batch. Returns false if nothing to do. */
async function startNextChunk(
  deps: EngineDeps,
  lane: LaneRow,
  pa: ProviderAgentRow,
): Promise<boolean> {
  const { sql } = deps;
  const [flags] = await sql<
    { dispatch_paused: boolean }[]
  >`select dispatch_paused from callingagex.platform_flags where id = 1`;
  const campaigns = await sql<CampaignRow[]>`
    select id, org_id, status, to_char(window_start, 'HH24:MI') as window_start, to_char(window_end, 'HH24:MI') as window_end,
           days_of_week, est_minutes_per_call
    from callingagex.campaigns
    where agent_id = ${pa.agent_id} and status = 'running'
    order by started_at`;
  await completeFinishedCampaigns(sql);
  if (campaigns.length === 0) {
    await bump(sql, lane.provider_agent_id, 300);
    return false;
  }
  if (flags?.dispatch_paused) {
    for (const c of campaigns) await setBlocked(sql, c.id, 'platform_paused');
    await bump(sql, lane.provider_agent_id, 60);
    return false;
  }
  const [agent] = await sql<
    { status: string }[]
  >`select status from callingagex.agents where id = ${pa.agent_id}`;
  if (!agent || !['live', 'update_pending'].includes(agent.status) || pa.state !== 'live') {
    for (const c of campaigns) await setBlocked(sql, c.id, 'agent_not_live');
    await bump(sql, lane.provider_agent_id, 60);
    return false;
  }
  const [settings] = await sql<{ chunk_size: number; cap: number; start: string; end: string }[]>`
    select chunk_size, frequency_cap_24h as cap, to_char(hard_window_start, 'HH24:MI') as start,
           to_char(hard_window_end, 'HH24:MI') as end
    from callingagex.platform_settings where id = 1`;

  for (const campaign of campaigns) {
    const window = effectiveWindow(
      { start: campaign.window_start, end: campaign.window_end, days: campaign.days_of_week },
      { start: settings!.start, end: settings!.end },
    );
    const state = windowState(window, nowOf(deps), deps.windowMarginMinutes ?? 15);
    if (!state.open || state.closingSoon) {
      await setBlocked(sql, campaign.id, 'outside_window');
      continue;
    }
    const outcome = await withService(sql, async (tx) => {
      const candidates = await tx<{ id: string; phone_e164: string; contact_id: string | null }[]>`
        select id, phone_e164, contact_id from callingagex.campaign_recipients
        where campaign_id = ${campaign.id} and status = 'pending'
        order by id limit ${settings!.chunk_size} for update skip locked`;
      if (candidates.length === 0) return 'empty' as const;

      // Re-check every rule at send time: do-not-call, frequency cap, already in another live batch.
      const blocked = await tx<{ id: string; reason: string }[]>`
        select r.id,
               case when exists (select 1 from callingagex.suppression_entries s
                                  where s.phone_e164 = r.phone_e164 and (s.org_id = ${campaign.org_id} or s.org_id is null))
                         or exists (select 1 from callingagex.contacts c where c.id = r.contact_id and c.opted_out_at is not null)
                      then 'do_not_call'
                    when (select count(*) from callingagex.calls c
                           where c.org_id = ${campaign.org_id} and c.to_number = r.phone_e164
                             and c.provider_created_at > now() - interval '24 hours') >= ${settings!.cap}
                      then 'frequency_cap'
                    when exists (select 1 from callingagex.campaign_recipients o
                                  where o.org_id = ${campaign.org_id} and o.phone_e164 = r.phone_e164
                                    and o.campaign_id <> ${campaign.id} and o.status in ('queued', 'dispatched'))
                      then 'in_another_campaign'
               end as reason
        from callingagex.campaign_recipients r
        where r.id = any(${tx.array(candidates.map((c) => c.id))}::uuid[])`;
      const skip = blocked.filter((b) => b.reason);
      for (const b of skip) {
        await tx`update callingagex.campaign_recipients
                 set status = ${b.reason === 'in_another_campaign' ? 'pending' : 'skipped'},
                     skip_reason = ${b.reason === 'in_another_campaign' ? null : b.reason}, updated_at = now()
                 where id = ${b.id}`;
      }
      const ready = candidates.filter((c) => !skip.some((s) => s.id === c.id));
      if (ready.length === 0) return skip.length ? ('retry' as const) : ('empty' as const);

      const [seq] = await tx<{ n: number }[]>`
        select coalesce(max(seq), 0) + 1 as n from callingagex.dispatch_chunks where campaign_id = ${campaign.id}`;
      const [chunk] = await tx<{ id: string }[]>`
        insert into callingagex.dispatch_chunks (org_id, campaign_id, provider_agent_id, seq, numbers_count)
        values (${campaign.org_id}, ${campaign.id}, ${pa.id}, ${seq!.n}, ${ready.length}) returning id`;
      // Minutes are reserved before any number is sent. Fails → no batch (prepaid guarantee).
      const [hold] = await tx<{ id: string }[]>`
        select callingagex.reserve_minutes(${campaign.org_id}, ${ready.length * campaign.est_minutes_per_call},
                                           'campaign_chunk', ${chunk!.id}, ${`hold:chunk:${chunk!.id}`},
                                           interval '6 hours') as id`;
      await tx`update callingagex.dispatch_chunks set hold_id = ${hold!.id} where id = ${chunk!.id}`;
      await tx`update callingagex.campaign_recipients set status = 'queued', chunk_id = ${chunk!.id}, updated_at = now()
               where id = any(${tx.array(ready.map((r) => r.id))}::uuid[])`;
      await tx`update callingagex.agent_lanes set active_chunk_id = ${chunk!.id} where provider_agent_id = ${lane.provider_agent_id}`;
      return chunk!.id;
    }).catch(async (err: { hint?: string }) => {
      if (err?.hint === 'insufficient_minutes' || err?.hint === 'org_suspended') {
        await setBlocked(sql, campaign.id, err.hint);
        return 'blocked' as const;
      }
      throw err;
    });

    if (outcome === 'empty' || outcome === 'blocked') continue;
    if (outcome === 'retry') return startNextChunk(deps, lane, pa);
    const chunk = (await loadChunk(sql, outcome))!;
    await sendChunk(deps, { ...lane, active_chunk_id: chunk.id }, pa, chunk);
    return true;
  }
  await completeFinishedCampaigns(sql);
  await bump(sql, lane.provider_agent_id, 60);
  return false;
}

/** One step for one lane. Safe to call repeatedly; all state lives in the database. */
export async function processLane(deps: EngineDeps, laneId: string): Promise<void> {
  const { sql } = deps;
  const [lane] = await sql<LaneRow[]>`
    select provider_agent_id, org_id, active_chunk_id, consecutive_errors from callingagex.agent_lanes
    where provider_agent_id = ${laneId}`;
  if (!lane) return;
  const [pa] = await sql<ProviderAgentRow[]>`
    select id, external_agent_id, agent_id, org_id, state, provider_account_id
    from callingagex.provider_agents where id = ${laneId}`;
  if (!pa?.agent_id) return bump(sql, laneId, 300);

  try {
    if (!lane.active_chunk_id) {
      await startNextChunk(deps, lane, pa);
      return;
    }
    const chunk = await loadChunk(sql, lane.active_chunk_id);
    if (!chunk || ['closed', 'canceled', 'send_failed'].includes(chunk.status)) {
      await sql`update callingagex.agent_lanes set active_chunk_id = null where provider_agent_id = ${laneId}`;
      return bump(sql, laneId, 0);
    }
    if (chunk.status === 'prepared') return sendChunk(deps, lane, pa, chunk);
    if (chunk.status === 'sending') {
      // We crashed mid-send last time: find out whether the provider accepted it.
      const job = await deps.provider.getDispatch(pa.external_agent_id);
      if (job?.state === 'running' && job.total === chunk.numbers_count) {
        await sql`update callingagex.dispatch_chunks set status = 'sent' where id = ${chunk.id}`;
        await sql`update callingagex.campaign_recipients set status = 'dispatched' where chunk_id = ${chunk.id} and status = 'queued'`;
      } else {
        await sql`update callingagex.dispatch_chunks set status = 'prepared' where id = ${chunk.id}`;
      }
      return bump(sql, laneId, 5);
    }
    return pollChunk(deps, lane, pa, chunk);
  } catch (err) {
    deps.log.error({ err, laneId }, 'lane step failed');
    const delay = Math.min(300, 10 * 2 ** Math.min(lane.consecutive_errors, 5));
    await bump(sql, laneId, delay, { errors: 'inc' });
    if (isProviderError(err) && err.code === 'auth_failed')
      await pausePlatform(sql, 'provider_auth_failed', deps.log);
  }
}

/** Processes every lane that is due. Called every few seconds by the worker. */
export async function tickLanes(deps: EngineDeps): Promise<number> {
  const due = await deps.sql<{ provider_agent_id: string }[]>`
    select provider_agent_id from callingagex.agent_lanes where next_action_at <= now()
    order by next_action_at limit 20`;
  for (const lane of due) await processLane(deps, lane.provider_agent_id);
  return due.length;
}

// ---------------------------------------------------------------------------------- scheduled jobs
/** campaigns.scheduler (every minute): starts scheduled campaigns and finishes completed ones. */
export async function campaignScheduler(sql: Sql) {
  const started = await sql<{ id: string; agent_id: string; org_id: string }[]>`
    update callingagex.campaigns set status = 'running', started_at = now()
     where status = 'scheduled' and schedule_start_at <= now()
    returning id, agent_id, org_id`;
  for (const c of started) {
    await sql`
      insert into callingagex.agent_lanes (provider_agent_id, org_id)
      select id, ${c.org_id} from callingagex.provider_agents where agent_id = ${c.agent_id} and unlinked_at is null
      on conflict (provider_agent_id) do update set next_action_at = now()`;
  }
  // Wake lanes whose campaigns were waiting for the window, minutes or the platform.
  await sql`
    update callingagex.agent_lanes l set next_action_at = now()
     where l.active_chunk_id is null and l.next_action_at > now() + interval '30 seconds'
       and exists (select 1 from callingagex.campaigns k
                    join callingagex.provider_agents pa on pa.agent_id = k.agent_id and pa.id = l.provider_agent_id
                   where k.status = 'running')`;
  await completeFinishedCampaigns(sql);
  return started.length;
}

const TRANSCRIPT_BACKOFF_MIN = [1, 5, 15, 60, 360];

/** calls.transcripts (every minute): fetches transcripts that arrive after the call ends. */
export async function transcriptSweep(deps: EngineDeps) {
  const { sql, provider } = deps;
  const due = await sql<
    { id: string; provider_call_id: string; transcript_attempts: number; ingested_at: Date }[]
  >`
    select id, provider_call_id, transcript_attempts, ingested_at from callingagex.calls
    where transcript_state = 'pending' and next_transcript_check <= now()
    order by next_transcript_check limit 50`;
  for (const call of due) {
    try {
      const fresh = await provider.getCall(call.provider_call_id);
      if (fresh.transcript) {
        await sql`update callingagex.calls set transcript = ${fresh.transcript}, summary = coalesce(${fresh.summary}, summary),
                  transcript_state = 'available', next_transcript_check = null where id = ${call.id}`;
        continue;
      }
    } catch (err) {
      if (!isProviderError(err) || err.code !== 'not_found') throw err;
    }
    const attempts = call.transcript_attempts + 1;
    const giveUp =
      attempts >= TRANSCRIPT_BACKOFF_MIN.length ||
      Date.now() - call.ingested_at.getTime() > 86_400_000;
    await sql`update callingagex.calls
              set transcript_attempts = ${attempts},
                  transcript_state = ${giveUp ? 'unavailable' : 'pending'},
                  next_transcript_check = ${giveUp ? null : sql`now() + ${`${TRANSCRIPT_BACKOFF_MIN[attempts]} minutes`}::interval`}
              where id = ${call.id}`;
  }
  return due.length;
}

/** calls.backfill (nightly): re-reads two days of calls for every linked agent to catch anything missed. */
export async function callsBackfill(deps: EngineDeps) {
  const agents = await deps.sql<ProviderAgentRow[]>`
    select id, external_agent_id, agent_id, org_id, state, provider_account_id
    from callingagex.provider_agents where agent_id is not null and unlinked_at is null`;
  let total = 0;
  for (const pa of agents)
    total += await ingestAgentCalls(deps, pa, new Date(Date.now() - 2 * 86_400_000));
  return total;
}
