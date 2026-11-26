import { withService, type Sql } from '@agex/db';
import type { PlivoClient } from '@agex/providers';
import { callCost, DEFAULT_RATES, type CallUsage, type CostRates } from './costs';
import { completeFinishedCampaigns } from './engine';
import type { JobLogger } from './jobs';
import type { Summarizer } from './summary';

/** Optional extras for finalizing: post-call summaries and cost rates. */
export interface FinalizeOptions {
  summarizer?: Summarizer | null;
  rates?: CostRates;
}

/**
 * After a call ends: bill it once, record it in call history, and update the campaign.
 *
 * - Billing: answered calls per started minute, from the provider's billed duration (falls back
 *   to the duration in the hangup callback). Unanswered, busy, failed and voicemail calls are free.
 * - Minutes come out of the call's hold; whatever was reserved but not used goes back at once.
 * - Idempotent: a call is finalized exactly once (row lock + finalized_at), however often this runs.
 */

const CALL_STATUS: Record<string, 'answered' | 'no_answer' | 'busy' | 'failed'> = {
  completed: 'answered',
  no_answer: 'no_answer',
  voicemail: 'no_answer',
  busy: 'busy',
  failed: 'failed',
  canceled: 'failed',
};

interface VoiceCallRow {
  id: string;
  org_id: string;
  agent_id: string;
  campaign_id: string | null;
  recipient_id: string | null;
  purpose: string;
  to_number: string;
  status: string;
  call_uuid: string | null;
  hold_id: string | null;
  duration_seconds: number | null;
  bill_duration_seconds: number | null;
  transcript: { role: string; text: string }[];
  outcome: { notes?: string | null; result?: string } | null;
  usage: CallUsage;
  summary: string | null;
  created_at: Date;
  finalized_at: Date | null;
  ended_at: Date | null;
}

export async function finalizeVoiceCall(
  sql: Sql,
  plivo: PlivoClient | null,
  voiceCallId: string,
  log: JobLogger,
  options: FinalizeOptions = {},
): Promise<'finalized' | 'skipped'> {
  // Network calls first, outside the transaction: the provider's billed duration and amount,
  // and the post-call summary (so the call.completed webhook already carries it).
  const [peek] = await sql<
    {
      call_uuid: string | null;
      status: string;
      finalized_at: Date | null;
      transcript: { role: string; text: string }[];
      outcome: { result?: string; answers?: Record<string, string> } | null;
      summary_state: string;
    }[]
  >`
    select call_uuid, status, finalized_at, transcript, outcome, summary_state
    from callingagex.voice_calls where id = ${voiceCallId}`;
  if (!peek || peek.finalized_at) return 'skipped';
  let providerBill: number | null = null;
  let providerAmount: number | null = null;
  if (plivo && peek.call_uuid && peek.status === 'completed') {
    try {
      const details = await plivo.getCall(peek.call_uuid);
      providerBill = details.billDurationSeconds;
      providerAmount = details.totalAmount;
    } catch (err) {
      log.info({ err, voiceCallId }, 'provider call details unavailable; using callback duration');
    }
  }
  if (
    options.summarizer &&
    peek.summary_state === 'none' &&
    peek.transcript.some((t) => t.role === 'caller')
  ) {
    try {
      const s = await options.summarizer.summarize({
        transcript: peek.transcript,
        answers: peek.outcome?.answers ?? {},
        outcome: peek.outcome?.result ?? null,
      });
      await sql`
        update callingagex.voice_calls
           set summary = ${s?.text ?? null}, summary_state = ${s ? 'done' : 'failed'},
               usage = usage || ${sql.json(
                 s
                   ? {
                       summary_model: s.model,
                       summary_input_tokens: s.input_tokens,
                       summary_output_tokens: s.output_tokens,
                     }
                   : {},
               )}
         where id = ${voiceCallId}`;
    } catch (err) {
      // A missing summary never holds up billing.
      log.error({ err, voiceCallId }, 'post-call summary failed');
      await sql`update callingagex.voice_calls set summary_state = 'failed' where id = ${voiceCallId}`;
    }
  }

  return withService(sql, async (tx) => {
    const [v] = await tx<VoiceCallRow[]>`
      select * from callingagex.voice_calls where id = ${voiceCallId} for update`;
    if (!v || v.finalized_at || !v.ended_at) return 'skipped' as const;
    const status = CALL_STATUS[v.status] ?? 'failed';
    const seconds =
      status === 'answered'
        ? (providerBill ?? v.bill_duration_seconds ?? v.duration_seconds ?? 0)
        : 0;
    const minutes = seconds > 0 ? Math.ceil(seconds / 60) : 0;
    const transcriptText = v.transcript
      .map((t) => `${t.role === 'agent' ? 'Agent' : 'Customer'}: ${t.text}`)
      .join('\n');
    const [account] = await tx<{ id: string; cost: number }[]>`
      select id, cost_per_minute_paise as cost from callingagex.provider_accounts where provider_code = 'plivo' limit 1`;
    const cost = callCost(
      {
        usage: v.usage,
        connectedSeconds: status === 'answered' ? (v.duration_seconds ?? seconds) : 0,
        providerAmount: status === 'answered' ? providerAmount : null,
      },
      options.rates ?? DEFAULT_RATES,
    );
    // The ledger records our real cost per billed minute (for margin reports).
    const costPerMinute = minutes > 0 ? Math.ceil(cost.total_paise / minutes) : account!.cost;

    let callId: string | null = null;
    if (v.purpose === 'campaign') {
      const [call] = await tx<{ id: string }[]>`
        insert into callingagex.calls (org_id, provider_account_id, provider_agent_id, agent_id, provider_call_id, origin,
          campaign_id, recipient_id, to_number, status, duration_seconds, billed_minutes, billing_state,
          provider_created_at, summary, transcript, transcript_state)
        values (${v.org_id}, ${account!.id}, null, ${v.agent_id}, ${v.call_uuid ?? v.id}, 'campaign',
                ${v.campaign_id}, ${v.recipient_id}, ${v.to_number}, ${status}, ${status === 'answered' ? seconds : null},
                ${minutes}, 'pending', ${v.created_at}, ${v.summary ?? v.outcome?.notes ?? null},
                ${transcriptText || null}, ${transcriptText ? 'available' : 'none'})
        on conflict (provider_account_id, provider_call_id) do nothing
        returning id`;
      callId = call?.id ?? null;
    }

    // Bill (from the hold), then return what wasn't used.
    if (minutes > 0) {
      await tx`select callingagex.settle_usage(${v.org_id}, ${v.hold_id}, ${callId}, ${minutes}, ${costPerMinute},
               ${`usage:vc:${v.id}`})`;
    }
    if (v.hold_id) await tx`select callingagex.release_hold(${v.hold_id})`;
    if (callId) {
      // Billing decided: this also emits the call.completed webhook and updates the stats.
      await tx`update callingagex.calls set billing_state = ${minutes > 0 ? 'settled' : 'not_billable'} where id = ${callId}`;
    }
    if (v.recipient_id) {
      await tx`update callingagex.campaign_recipients
               set status = ${status}, best_call_id = coalesce(${callId}, best_call_id), updated_at = now()
               where id = ${v.recipient_id}`;
    }
    if (v.campaign_id && v.recipient_id) {
      await tx`update callingagex.contacts c set last_call_status = ${status}, last_called_at = now(),
               call_count = call_count + 1
               from callingagex.campaign_recipients r where r.id = ${v.recipient_id} and c.id = r.contact_id`;
    }
    await tx`update callingagex.voice_calls set finalized_at = now(), call_id = ${callId},
             cost_paise = ${cost.total_paise},
             cost_breakdown = ${tx.json({ billed_minutes: minutes, billed_seconds: seconds, ...cost })}
             where id = ${v.id}`;
    return 'finalized' as const;
  }).then(async (r) => {
    if (r === 'finalized') await completeFinishedCampaigns(sql);
    return r;
  });
}

/**
 * Safety net (every few minutes): finalizes ended calls whose job was lost, and closes calls the
 * provider never reported back on (over 20 minutes old: past the 15-minute call limit).
 */
export async function sweepVoiceCalls(
  sql: Sql,
  plivo: PlivoClient | null,
  log: JobLogger,
  options: FinalizeOptions = {},
): Promise<number> {
  await sql`
    update callingagex.voice_calls set status = 'failed', ended_at = now(), hangup_cause = 'no_provider_report'
    where ended_at is null and created_at < now() - interval '20 minutes'`;
  const pending = await sql<{ id: string }[]>`
    select id from callingagex.voice_calls where finalized_at is null and ended_at is not null
    order by ended_at limit 200`;
  let n = 0;
  for (const p of pending) {
    if ((await finalizeVoiceCall(sql, plivo, p.id, log, options)) === 'finalized') n += 1;
  }
  return n;
}
