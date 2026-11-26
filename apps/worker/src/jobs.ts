import {
  evaluateAlerts,
  istToday,
  addDaysIso,
  notify,
  platformKpis,
  poolStatus,
  syncAlerts,
  type Sql,
} from '@agex/db';
import type { PlivoClient, RazorpayClient, VoiceProvider } from '@agex/providers';
import { formatAlert, formatINR, JOBS, sendTelegram } from '@agex/shared';
import type PgBoss from 'pg-boss';
import { checkTestCall, sendTestCall, syncAgents, verifyLink } from './agent-jobs';
import { importContacts } from './contacts-import';
import { finalizeVoiceCall, sweepVoiceCalls, type FinalizeOptions } from './finalize';
import type { DialerConfig } from './dialer';
import { placeTestCall } from './test-call';
import { reconcilePayments } from './payments';
import { deliverWebhooks } from './webhooks';
import { callsBackfill, campaignScheduler, transcriptSweep } from './engine';

export interface JobLogger {
  info(obj: object, message: string): void;
  error(obj: object, message: string): void;
}

/** Releases minute holds that outlived their expiry (crash safety for calls that never settled). */
export async function expireHolds(sql: Sql, log: JobLogger): Promise<number> {
  const [row] = await sql<{ n: number }[]>`select callingagex.expire_holds() as n`;
  const n = row?.n ?? 0;
  if (n > 0) log.info({ released: n }, 'expired minute holds released');
  return n;
}

/** Checks that every wallet matches its ledger. Any problem is logged as an error (alerting). */
export async function checkWalletInvariants(
  sql: Sql,
  log: JobLogger,
): Promise<{ org_id: string; problem: string }[]> {
  const problems = await sql<{ org_id: string; problem: string }[]>`
    select * from callingagex.check_wallet_invariants()`;
  if (problems.length > 0) {
    log.error({ problems }, 'WALLET INVARIANT VIOLATION — investigate immediately');
  } else {
    log.info({}, 'wallet invariants ok');
  }
  return [...problems];
}

/** Warns organizations whose balance fell to their low-balance threshold (at most once a day). */
export async function lowBalanceAlerts(sql: Sql, log: JobLogger): Promise<number> {
  const low = await sql<
    { org_id: string; available_minutes: number; low_balance_minutes: number }[]
  >`
    update callingagex.wallets w set low_balance_notified_at = now()
      from callingagex.org_settings s
     where s.org_id = w.org_id
       and w.lifetime_credited_minutes > 0
       and w.available_minutes <= s.low_balance_minutes
       and (w.low_balance_notified_at is null or w.low_balance_notified_at < now() - interval '24 hours')
    returning w.org_id, w.available_minutes, s.low_balance_minutes`;
  for (const w of low) {
    await sql`select callingagex.emit_webhook(${w.org_id}, 'balance.low', ${sql.json({
      available_minutes: w.available_minutes,
      threshold_minutes: w.low_balance_minutes,
    })})`;
    await notify(sql, {
      orgId: w.org_id,
      minRole: 'admin',
      type: 'billing.low_balance',
      title: `Low balance: ${Math.max(0, w.available_minutes)} minutes left`,
      body: 'Campaigns pause when minutes run out. Buy more to keep calling.',
      link: '/app/billing',
      severity: 'warning',
    });
  }
  if (low.length) log.info({ count: low.length }, 'low balance alerts sent');
  return low.length;
}

export interface AlertTarget {
  token?: string;
  chatId?: string;
}

/** Re-checks every alert condition, stores the result, and pushes new or worse ones out. */
export async function staffAlerts(
  sql: Sql,
  target: AlertTarget,
  log: JobLogger,
  send: typeof sendTelegram = sendTelegram,
): Promise<number> {
  const toSend = await sql.begin((tx) => evaluateAlerts(tx).then((c) => syncAlerts(tx, c)));
  for (const a of toSend) {
    if (a.severity === 'critical') log.error({ alert: a.key }, a.title);
    else log.info({ alert: a.key }, a.title);
    await send(target, formatAlert(a));
  }
  return toSend.length;
}

/** Yesterday in numbers, for the 09:00 India-time message to the owner. */
export async function dailySummary(
  sql: Sql,
  target: AlertTarget,
  log: JobLogger,
  send: typeof sendTelegram = sendTelegram,
  now = new Date(),
): Promise<string> {
  const day = addDaysIso(istToday(now), -1);
  const k = await platformKpis(sql, day, day);
  const pool = await poolStatus(sql);
  const [work] = await sql<
    { setup_overdue: number; open_requests: number; open_support: number; alerts: number }[]
  >`
    select (select count(*)::int from callingagex.agent_setup_tasks where status in ('open', 'in_progress') and due_at < now()) as setup_overdue,
           (select count(*)::int from callingagex.purchase_requests where status = 'open') as open_requests,
           (select count(*)::int from callingagex.support_requests where status = 'open') as open_support,
           (select count(*)::int from callingagex.staff_alerts where resolved_at is null and severity = 'critical') as alerts`;
  const pct = (n: number | null) => (n == null ? '—' : `${Math.round(n * 100)}%`);
  const text = [
    `📊 Calling Agex: ${day}`,
    `Revenue sold ${formatINR(k.revenue_sold_paise)} (+ GST ${formatINR(k.gst_paise)}) · ${k.purchases} purchase(s)`,
    `Minutes sold ${k.minutes_sold} · used ${k.minutes_used}`,
    `Margin ${formatINR(k.gross_margin_paise)} (${pct(k.margin_pct)}) on ${formatINR(k.revenue_consumed_paise)} used`,
    `Calls ${k.calls_attempted} · answer rate ${pct(k.answer_rate)}`,
    `Sign-ups ${k.signups} · new organizations ${k.new_orgs} · new paying ${k.new_paying_orgs}`,
    pool.estimate_minutes == null
      ? `Pool: balance not recorded · owed ${pool.liability_minutes} min`
      : `Pool ≈ ${pool.estimate_minutes} min · owed ${pool.liability_minutes} min · coverage ${pool.coverage == null ? '—' : `${pool.coverage.toFixed(2)}×`}${pool.days_left != null ? ` · ~${pool.days_left} days left` : ''}`,
    `Waiting: ${work!.open_requests} purchase request(s), ${work!.open_support} support, ${work!.setup_overdue} overdue setup task(s)`,
    work!.alerts ? `🔴 ${work!.alerts} critical alert(s) open` : 'No critical alerts',
  ].join('\n');
  log.info({ day }, 'daily summary prepared');
  await send(target, text);
  return text;
}

/** Clears transcripts older than each organization's retention setting (summaries are kept). */
export async function retentionPurge(sql: Sql, log: JobLogger): Promise<number> {
  const rows = await sql<{ n: number }[]>`
    with purged as (
      update callingagex.calls c set transcript = null, transcript_state = 'purged'
        from callingagex.org_settings s
       where s.org_id = c.org_id and c.transcript_state = 'available'
         and c.provider_created_at < now() - make_interval(days => s.transcript_retention_days)
      returning 1)
    select count(*)::int as n from purged`;
  const n = rows[0]?.n ?? 0;
  if (n) log.info({ purged: n }, 'transcripts past retention cleared');
  await sql`delete from callingagex.api_idempotency where created_at < now() - interval '2 days'`;
  return n;
}

export const SCHEDULES = [
  { name: JOBS.holdsExpire, cron: '*/10 * * * *' },
  { name: JOBS.walletInvariants, cron: '30 2 * * *' }, // 02:30 India time
  { name: JOBS.agentsSync, cron: '*/5 * * * *' },
  { name: JOBS.campaignsScheduler, cron: '* * * * *' },
  { name: JOBS.callsTranscripts, cron: '* * * * *' },
  { name: JOBS.callsBackfill, cron: '0 2 * * *' },
  { name: JOBS.walletLowBalance, cron: '*/15 * * * *' },
  { name: JOBS.staffAlerts, cron: '*/5 * * * *' },
  { name: JOBS.dailySummary, cron: '0 9 * * *' }, // 09:00 India time
  { name: JOBS.retentionPurge, cron: '15 3 * * *' },
  { name: JOBS.webhooksDeliver, cron: '* * * * *' },
  { name: JOBS.paymentsReconcile, cron: '*/30 * * * *' },
  { name: JOBS.voiceSweep, cron: '*/5 * * * *' },
] as const;

export async function registerJobs(
  boss: PgBoss,
  sql: Sql,
  provider: VoiceProvider,
  log: JobLogger,
  alertTarget: AlertTarget = {},
  razorpay: RazorpayClient | null = null,
  plivo: PlivoClient | null = null,
  caller: Pick<DialerConfig, 'plivo' | 'fromNumber' | 'publicBaseUrl'> | null = null,
  finalizeOptions: FinalizeOptions = {},
): Promise<void> {
  for (const name of Object.values(JOBS)) await boss.createQueue(name);
  for (const { name, cron } of SCHEDULES) {
    await boss.schedule(name, cron, {}, { tz: 'Asia/Kolkata' });
  }
  const enqueueCheck = async (testCallId: string, delaySeconds: number) => {
    await boss.send(JOBS.testCallCheck, { testCallId }, { startAfter: delaySeconds });
  };
  type Job = { data: Record<string, unknown> };
  const each = (fn: (data: Record<string, unknown>) => Promise<unknown>) => async (jobs: Job[]) => {
    for (const job of jobs) await fn(job.data);
  };
  await boss.work(
    JOBS.agentsSync,
    each(() => syncAgents(sql, provider, log)),
  );
  await boss.work(
    JOBS.agentsVerifyLink,
    each((d) => verifyLink(sql, provider, String(d.providerAgentId), log)),
  );
  await boss.work(
    JOBS.testCallSend,
    each((d) => sendTestCall(sql, provider, String(d.testCallId), enqueueCheck, log)),
  );
  await boss.work(
    JOBS.testCallCheck,
    each((d) => checkTestCall(sql, provider, String(d.testCallId), enqueueCheck)),
  );
  const deps = { sql, provider, log };
  await boss.work(
    JOBS.contactsImport,
    each((d) => importContacts(sql, String(d.importId), log)),
  );
  await boss.work(
    JOBS.campaignsScheduler,
    each(() => campaignScheduler(sql)),
  );
  await boss.work(
    JOBS.callsTranscripts,
    each(() => transcriptSweep(deps)),
  );
  await boss.work(
    JOBS.callsBackfill,
    each(() => callsBackfill(deps)),
  );
  await boss.work(
    JOBS.walletLowBalance,
    each(() => lowBalanceAlerts(sql, log)),
  );
  await boss.work(JOBS.holdsExpire, async () => {
    await expireHolds(sql, log);
  });
  await boss.work(JOBS.walletInvariants, async () => {
    await checkWalletInvariants(sql, log);
  });
  await boss.work(JOBS.staffAlerts, async () => {
    await staffAlerts(sql, alertTarget, log);
  });
  await boss.work(JOBS.dailySummary, async () => {
    await dailySummary(sql, alertTarget, log);
  });
  await boss.work(JOBS.retentionPurge, async () => {
    await retentionPurge(sql, log);
  });
  await boss.work(
    JOBS.voiceFinalize,
    each((d) => finalizeVoiceCall(sql, plivo, String(d.voiceCallId), log, finalizeOptions)),
  );
  await boss.work(
    JOBS.voiceTestCall,
    each((d) => placeTestCall(sql, caller, String(d.voiceCallId), log, finalizeOptions)),
  );
  await boss.work(JOBS.voiceSweep, async () => {
    await sweepVoiceCalls(sql, plivo, log, finalizeOptions);
  });
  await boss.work(JOBS.paymentsReconcile, async () => {
    await reconcilePayments(sql, razorpay, log);
  });
  await boss.work(JOBS.webhooksDeliver, async () => {
    // Drain the queue in this run (up to 10 rounds of 50).
    for (let i = 0; i < 10 && (await deliverWebhooks(sql, log)) === 50; i += 1);
  });
}
