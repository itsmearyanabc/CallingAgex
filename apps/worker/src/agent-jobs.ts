import { withService, type Sql } from '@agex/db';
import {
  billableMinutes,
  isProviderError,
  type ProviderAgent,
  type ProviderRequestLog,
  type VoiceProvider,
} from '@agex/providers';
import type { JobLogger } from './jobs';

/** How long to keep looking for a test call's result. */
export const TEST_CALL_CHECK_WINDOW_MS = 10 * 60_000;
export const TEST_CALL_CHECK_EVERY_SECONDS = 10;

export type EnqueueCheck = (testCallId: string, delaySeconds: number) => Promise<void>;

export async function defaultAccount(sql: Sql): Promise<{ id: string; cost: number }> {
  const [row] = await sql<{ id: string; cost: number }[]>`
    select id, cost_per_minute_paise as cost from callingagex.provider_accounts where provider_code = 'humanawaaz'
    order by is_default desc limit 1`;
  if (!row) throw new Error('No legacy provider account');
  return row;
}

/** Writes one row per provider request (no phone numbers, no transcripts). Never throws. */
export function providerRequestLogger(sql: Sql, log: JobLogger) {
  let accountId: string | null = null;
  return (entry: ProviderRequestLog) => {
    void (async () => {
      accountId ??= (await defaultAccount(sql)).id;
      await sql`
        insert into callingagex.provider_api_log
          (provider_account_id, method, path_template, status_code, duration_ms, error_code, numbers_count)
        values (${accountId}, ${entry.method}, ${entry.pathTemplate}, ${entry.statusCode},
                ${entry.durationMs}, ${entry.errorCode}, ${entry.numbersCount ?? null})`;
    })().catch((err) => log.error({ err }, 'could not write provider api log'));
  };
}

/** Stops all new calls platform-wide (e.g. our provider pool is empty or the key was revoked). */
export async function pausePlatform(sql: Sql, reason: string, log: JobLogger) {
  await sql`
    update callingagex.platform_flags
       set dispatch_paused = true, dispatch_paused_reason = ${reason}, dispatch_paused_at = now()
     where id = 1 and not dispatch_paused`;
  log.error({ reason }, 'CALLING PAUSED PLATFORM-WIDE — action needed');
}

async function applyAgent(sql: Sql, providerAgentId: string, agent: ProviderAgent) {
  await withService(sql, async (tx) => {
    const [row] = await tx<{ agent_id: string | null }[]>`
      update callingagex.provider_agents
         set name = ${agent.name}, state = ${agent.state}, language = ${agent.language},
             gender = ${agent.gender}, phone_number = ${agent.phoneNumber},
             last_synced_at = now(), missing_since = null,
             verified_at = case when agent_id is not null then coalesce(verified_at, now()) else verified_at end
       where id = ${providerAgentId}
      returning agent_id`;
    if (row?.agent_id) await syncPausedState(tx, row.agent_id, agent.state);
  });
}

/** A voice agent paused/unpublished in the studio pauses our agent; publishing resumes it. */
async function syncPausedState(
  tx: Parameters<Parameters<typeof withService>[1]>[0],
  agentId: string,
  state: string,
) {
  const [agent] = await tx<{ live_version_id: string | null; paused_reason: string | null }[]>`
    select live_version_id, paused_reason from callingagex.agents where id = ${agentId} for update`;
  if (!agent?.live_version_id) return;
  if (state !== 'live' && agent.paused_reason === null) {
    await tx`update callingagex.agents set paused_reason = 'platform' where id = ${agentId}`;
  } else if (state === 'live' && agent.paused_reason === 'platform') {
    await tx`update callingagex.agents set paused_reason = null where id = ${agentId}`;
  }
  await tx`select callingagex.refresh_agent_status(${agentId})`;
}

/** agents.sync — mirrors every voice agent in the provider account (linked and unassigned). */
export async function syncAgents(sql: Sql, provider: VoiceProvider, log: JobLogger) {
  let agents: ProviderAgent[];
  try {
    agents = await provider.listAgents();
  } catch (err) {
    if (isProviderError(err) && err.code === 'not_configured') {
      log.info({}, 'voice provider not configured; skipping agent sync');
      return { synced: 0, missing: 0 };
    }
    if (isProviderError(err) && err.code === 'auth_failed')
      await pausePlatform(sql, 'provider_auth_failed', log);
    throw err;
  }
  const account = await defaultAccount(sql);
  const seen: string[] = [];
  for (const agent of agents) {
    const [row] = await sql<{ id: string }[]>`
      insert into callingagex.provider_agents (provider_account_id, external_agent_id)
      values (${account.id}, ${agent.externalId})
      on conflict (provider_account_id, external_agent_id) do update set external_agent_id = excluded.external_agent_id
      returning id`;
    await applyAgent(sql, row!.id, agent);
    seen.push(agent.externalId);
  }
  const missing = await sql<{ id: string; agent_id: string | null }[]>`
    update callingagex.provider_agents
       set missing_since = coalesce(missing_since, now())
     where provider_account_id = ${account.id}
       and not (external_agent_id = any(${sql.array(seen.length ? seen : [''])}::text[]))
       and missing_since is null
    returning id, agent_id`;
  for (const row of missing) {
    if (row.agent_id) {
      log.error({ agentId: row.agent_id }, 'linked voice agent no longer exists at the provider');
      await withService(sql, (tx) => syncPausedState(tx, row.agent_id!, 'missing'));
    }
  }
  log.info({ synced: agents.length, missing: missing.length }, 'agents synced');
  return { synced: agents.length, missing: missing.length };
}

/** agents.verify_link — confirms a newly linked voice agent exists and records its details. */
export async function verifyLink(
  sql: Sql,
  provider: VoiceProvider,
  providerAgentId: string,
  log: JobLogger,
) {
  const [row] = await sql<{ external_agent_id: string }[]>`
    select external_agent_id from callingagex.provider_agents where id = ${providerAgentId}`;
  if (!row) return 'gone';
  try {
    await applyAgent(sql, providerAgentId, await provider.getAgent(row.external_agent_id));
    return 'verified';
  } catch (err) {
    if (isProviderError(err) && err.code === 'not_found') {
      await sql`update callingagex.provider_agents set verified_at = null, missing_since = coalesce(missing_since, now())
                where id = ${providerAgentId}`;
      log.info({ providerAgentId }, 'linked voice agent id not found at the provider');
      return 'not_found';
    }
    throw err;
  }
}

interface TestCallRow {
  id: string;
  org_id: string;
  status: string;
  to_number: string;
  recipient_name: string | null;
  hold_id: string | null;
  is_staff_test: boolean;
  sent_at: Date | null;
  check_until: Date | null;
  external_agent_id: string;
}

async function loadTestCall(sql: Sql, id: string): Promise<TestCallRow | undefined> {
  const [row] = await sql<TestCallRow[]>`
    select t.id, t.org_id, t.status, t.to_number, t.recipient_name, t.hold_id, t.is_staff_test,
           t.sent_at, t.check_until, pa.external_agent_id
    from callingagex.test_calls t
    join callingagex.provider_agents pa on pa.id = t.provider_agent_id
    where t.id = ${id}`;
  return row;
}

async function failTestCall(sql: Sql, call: TestCallRow, code: string) {
  await withService(sql, async (tx) => {
    await tx`update callingagex.test_calls set status = 'failed', error_code = ${code}, completed_at = now()
             where id = ${call.id} and status in ('requested', 'sent')`;
    if (call.hold_id) await tx`select callingagex.release_hold(${call.hold_id})`;
  });
}

/** test_calls.send — places the call. A timeout is treated as "maybe sent" and reconciled by checking. */
export async function sendTestCall(
  sql: Sql,
  provider: VoiceProvider,
  testCallId: string,
  enqueueCheck: EnqueueCheck,
  log: JobLogger,
) {
  const call = await loadTestCall(sql, testCallId);
  if (!call || call.status !== 'requested') return 'skipped';

  const [flags] = await sql<
    { dispatch_paused: boolean }[]
  >`select dispatch_paused from callingagex.platform_flags where id = 1`;
  if (flags?.dispatch_paused) {
    await failTestCall(sql, call, 'platform_paused');
    return 'failed';
  }
  try {
    const job = await provider.getDispatch(call.external_agent_id);
    if (job?.state === 'running') {
      await failTestCall(sql, call, 'agent_busy');
      return 'failed';
    }
  } catch (err) {
    if (isProviderError(err) && !err.transient) {
      await failTestCall(sql, call, err.code);
      if (err.code === 'auth_failed') await pausePlatform(sql, 'provider_auth_failed', log);
      return 'failed';
    }
    throw err; // transient: let the queue retry
  }

  // Record the send time *before* calling, so the result can be matched even if the response is lost.
  await sql`update callingagex.test_calls
            set status = 'sent', sent_at = now(), check_until = now() + ${`${TEST_CALL_CHECK_WINDOW_MS} milliseconds`}::interval
            where id = ${call.id}`;
  try {
    await provider.placeTestCall(
      call.external_agent_id,
      call.to_number,
      call.recipient_name ?? undefined,
    );
  } catch (err) {
    if (isProviderError(err) && err.code === 'unavailable') {
      log.info({ testCallId }, 'test call response lost; will reconcile by checking the call list');
    } else {
      const code = isProviderError(err) ? err.code : 'unknown';
      await failTestCall(sql, call, code);
      if (code === 'pool_empty') await pausePlatform(sql, 'provider_pool_empty', log);
      if (code === 'auth_failed') await pausePlatform(sql, 'provider_auth_failed', log);
      return 'failed';
    }
  }
  await enqueueCheck(call.id, TEST_CALL_CHECK_EVERY_SECONDS);
  return 'sent';
}

/** test_calls.check — finds the call in the provider's call list, stores the result and bills it. */
export async function checkTestCall(
  sql: Sql,
  provider: VoiceProvider,
  testCallId: string,
  enqueueCheck: EnqueueCheck,
) {
  const call = await loadTestCall(sql, testCallId);
  if (!call || call.status !== 'sent' || !call.sent_at) return 'skipped';
  const deadlinePassed = Date.now() > (call.check_until?.getTime() ?? 0);

  const { calls } = await provider.listCalls(call.external_agent_id, {
    days: 1,
    toNumber: call.to_number,
  });
  const used = await sql<{ provider_call_id: string }[]>`
    select provider_call_id from callingagex.test_calls where provider_call_id is not null and to_number = ${call.to_number}`;
  const usedIds = new Set(used.map((u) => u.provider_call_id));
  const match = calls
    .filter(
      (c) =>
        c.createdAt.getTime() >= call.sent_at!.getTime() - 60_000 && !usedIds.has(c.externalId),
    )
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];

  if (!match) {
    if (deadlinePassed) {
      await withService(sql, async (tx) => {
        await tx`update callingagex.test_calls set status = 'no_result', completed_at = now() where id = ${call.id}`;
        if (call.hold_id) await tx`select callingagex.release_hold(${call.hold_id})`;
      });
      return 'no_result';
    }
    await enqueueCheck(call.id, TEST_CALL_CHECK_EVERY_SECONDS);
    return 'waiting';
  }

  // Answered calls sometimes get their transcript a little later; wait for it until the deadline.
  if (match.status === 'answered' && !match.transcript && !deadlinePassed) {
    await enqueueCheck(call.id, TEST_CALL_CHECK_EVERY_SECONDS);
    return 'waiting_transcript';
  }

  const billed = billableMinutes(match);
  const account = await defaultAccount(sql);
  await withService(sql, async (tx) => {
    await tx`
      update callingagex.test_calls
         set status = 'completed', provider_call_id = ${match.externalId}, call_status = ${match.status},
             duration_seconds = ${match.durationSeconds}, billed_minutes = ${billed},
             transcript = ${match.transcript}, summary = ${match.summary}, completed_at = now()
       where id = ${call.id}`;
    if (!call.is_staff_test && billed > 0) {
      await tx`select callingagex.settle_usage(${call.org_id}, ${call.hold_id}, null, ${billed},
                                               ${account.cost}, ${`testcall-usage:${call.id}`})`;
    }
    if (call.hold_id) await tx`select callingagex.release_hold(${call.hold_id})`;
  });
  return 'completed';
}
