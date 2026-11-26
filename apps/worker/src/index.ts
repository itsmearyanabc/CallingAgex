import Anthropic from '@anthropic-ai/sdk';
import { createSql, ensureJobQueueInstalled, JOBS_SCHEMA, recordHeartbeat } from '@agex/db';
import { createHumanAwaazProvider, createPlivo, createRazorpay } from '@agex/providers';
import { createLogger, parseEnv } from '@agex/shared';
import PgBoss from 'pg-boss';
import { workerEnvSchema } from './env';
import { startHeartbeat } from './heartbeat';
import { providerRequestLogger } from './agent-jobs';
import { dialerTick } from './dialer';
import { tickLanes } from './engine';
import { registerJobs } from './jobs';
import { createClaudeSummarizer } from './summary';

const env = parseEnv(workerEnvSchema);
const log = createLogger('worker', env.LOG_LEVEL);
const sql = createSql(env.DATABASE_URL, { appName: 'agex-worker', max: 3 });

// The job queue lives in its own schema (callingagex_jobs), isolated from ARMEDIAS data.
const boss = new PgBoss({
  connectionString: env.DATABASE_URL,
  schema: JOBS_SCHEMA,
  application_name: 'agex-worker-queue',
  max: 3,
});
boss.on('error', (err) => log.error({ err }, 'job queue error'));

if (await ensureJobQueueInstalled(sql)) {
  log.info({ schema: JOBS_SCHEMA }, 'job queue tables installed');
}
await boss.start();
log.info({ workerId: env.WORKER_ID, version: env.APP_VERSION, env: env.APP_ENV }, 'worker started');

const provider = createHumanAwaazProvider({
  apiKey: env.HUMANAWAAZ_API_KEY,
  baseUrl: env.HUMANAWAAZ_BASE_URL,
  onRequest: providerRequestLogger(sql, log),
});
if (!env.HUMANAWAAZ_API_KEY)
  log.warn('HUMANAWAAZ_API_KEY not set: agent sync and test calls are disabled');
// Our own voice engine on Plivo replaces the old provider's engine when configured.
const plivo =
  env.PLIVO_AUTH_ID && env.PLIVO_AUTH_TOKEN
    ? createPlivo({ authId: env.PLIVO_AUTH_ID, authToken: env.PLIVO_AUTH_TOKEN })
    : null;
const dialerOn = Boolean(plivo && env.PLIVO_NUMBER && env.PUBLIC_BASE_URL);
await registerJobs(
  boss,
  sql,
  provider,
  log,
  { token: env.TELEGRAM_BOT_TOKEN, chatId: env.TELEGRAM_CHAT_ID },
  env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET
    ? createRazorpay({ keyId: env.RAZORPAY_KEY_ID, keySecret: env.RAZORPAY_KEY_SECRET })
    : null,
  plivo,
  dialerOn
    ? { plivo: plivo!, fromNumber: env.PLIVO_NUMBER!, publicBaseUrl: env.PUBLIC_BASE_URL! }
    : null,
  {
    summarizer: env.ANTHROPIC_API_KEY
      ? createClaudeSummarizer(
          new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 2, timeout: 60_000 }),
        )
      : null,
    rates: {
      telephonyPaisePerMinute: env.COST_TELEPHONY_PAISE_PER_MIN,
      providerCurrency: env.COST_PROVIDER_CURRENCY,
      sttPaisePerHour: env.COST_STT_PAISE_PER_HOUR,
      ttsPaisePer10kChars: env.COST_TTS_PAISE_PER_10K_CHARS,
      usdInr: env.COST_USD_INR,
    },
  },
);
log.info({}, 'jobs registered');

// The calling engine: every few seconds, advance every lane that is due.
// Only one worker process may run the engine (one container in docker-compose).
let engineBusy = false;
const engineTimer = setInterval(
  () => {
    if (engineBusy || (!dialerOn && !env.HUMANAWAAZ_API_KEY)) return;
    engineBusy = true;
    const step = dialerOn
      ? dialerTick(
          sql,
          {
            plivo: plivo!,
            fromNumber: env.PLIVO_NUMBER!,
            publicBaseUrl: env.PUBLIC_BASE_URL!,
            cps: env.VOICE_CPS,
            maxConcurrent: env.VOICE_MAX_CONCURRENT,
          },
          log,
        )
      : tickLanes({ sql, provider, log });
    step
      .catch((err) => log.error({ err }, 'engine tick failed'))
      .finally(() => {
        engineBusy = false;
      });
  },
  dialerOn ? 1000 : 5000,
);
log.info({ engine: dialerOn ? 'voice dialer' : 'legacy' }, 'calling engine selected');

const heartbeat = startHeartbeat({
  beat: () => recordHeartbeat(sql, env.WORKER_ID, env.APP_VERSION),
  intervalMs: env.HEARTBEAT_INTERVAL_MS,
  log,
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info({ signal }, 'worker shutting down');
  heartbeat.stop();
  clearInterval(engineTimer);
  try {
    await boss.stop({ graceful: true, timeout: 20_000 });
    await sql.end({ timeout: 5 });
  } catch (err) {
    log.error({ err }, 'error during shutdown');
  } finally {
    process.exit(0);
  }
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
