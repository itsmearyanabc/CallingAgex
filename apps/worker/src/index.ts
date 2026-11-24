import { createSql, ensureJobQueueInstalled, JOBS_SCHEMA, recordHeartbeat } from '@agex/db';
import { createHumanAwaazProvider, createRazorpay } from '@agex/providers';
import { createLogger, parseEnv } from '@agex/shared';
import PgBoss from 'pg-boss';
import { workerEnvSchema } from './env';
import { startHeartbeat } from './heartbeat';
import { providerRequestLogger } from './agent-jobs';
import { tickLanes } from './engine';
import { registerJobs } from './jobs';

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
await registerJobs(
  boss,
  sql,
  provider,
  log,
  { token: env.TELEGRAM_BOT_TOKEN, chatId: env.TELEGRAM_CHAT_ID },
  env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET
    ? createRazorpay({ keyId: env.RAZORPAY_KEY_ID, keySecret: env.RAZORPAY_KEY_SECRET })
    : null,
);
log.info({}, 'jobs registered');

// The calling engine: every few seconds, advance every lane that is due.
// Only one worker process may run the engine (one container in docker-compose).
let engineBusy = false;
const engineTimer = setInterval(() => {
  if (engineBusy || !env.HUMANAWAAZ_API_KEY) return;
  engineBusy = true;
  tickLanes({ sql, provider, log })
    .catch((err) => log.error({ err }, 'engine tick failed'))
    .finally(() => {
      engineBusy = false;
    });
}, 5000);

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
