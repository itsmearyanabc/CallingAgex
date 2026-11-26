import {
  createSql,
  ensureJobQueueInstalled,
  JOBS_SCHEMA,
  pingDb,
  syncAlerts,
  workerHeartbeatAgeSeconds,
  workerStaleAlert,
} from '@agex/db';
import { API_QUEUES, formatAlert, parseEnv, sendTelegram } from '@agex/shared';
import PgBoss from 'pg-boss';
import { buildApp } from './app';
import { supabaseVerifier } from './auth/verify';
import { apiEnvSchema } from './env';
import { supabaseAuthAdmin } from './lib/auth-admin';
import { turnstileVerifier } from './lib/turnstile';
import { createRazorpay } from '@agex/providers';

const env = parseEnv(apiEnvSchema);
const sql = createSql(env.DATABASE_URL, { appName: 'agex-api', max: env.DATABASE_POOL_MAX });

// The API only *queues* jobs; the worker runs them (and is the only holder of the provider key).
const boss = new PgBoss({
  connectionString: env.DATABASE_URL,
  schema: JOBS_SCHEMA,
  application_name: 'agex-api-queue',
  max: 2,
  supervise: false,
  schedule: false,
});
await ensureJobQueueInstalled(sql);
await boss.start();
for (const name of API_QUEUES) await boss.createQueue(name);

const app = await buildApp({
  logLevel: env.LOG_LEVEL,
  rateLimitPerMinute: env.RATE_LIMIT_PER_MINUTE,
  deps: {
    version: env.APP_VERSION,
    pingDb: () => pingDb(sql),
    workerHeartbeatAgeSeconds: () => workerHeartbeatAgeSeconds(sql),
  },
  services: {
    sql,
    verifyToken: supabaseVerifier(env.SUPABASE_URL, env.SUPABASE_JWKS_URL),
    authAdmin: supabaseAuthAdmin(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY),
    appUrl: env.APP_URL,
    allowInsecureWebhooks: env.APP_ENV === 'local',
    ...(env.CUSTOM_DOMAIN_TARGET ? { customDomainTarget: env.CUSTOM_DOMAIN_TARGET } : {}),
    ...(env.PLIVO_AUTH_TOKEN && env.VOICE_STREAM_URL && env.VOICE_STREAM_SECRET
      ? {
          telephony: {
            plivoAuthToken: env.PLIVO_AUTH_TOKEN,
            publicBaseUrl: new URL(env.APP_URL).origin,
            voiceStreamUrl: env.VOICE_STREAM_URL,
            streamSecret: env.VOICE_STREAM_SECRET,
          },
        }
      : {}),
    ...(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET && env.RAZORPAY_WEBHOOK_SECRET
      ? {
          razorpay: {
            client: createRazorpay({
              keyId: env.RAZORPAY_KEY_ID,
              keySecret: env.RAZORPAY_KEY_SECRET,
            }),
            keySecret: env.RAZORPAY_KEY_SECRET,
            webhookSecret: env.RAZORPAY_WEBHOOK_SECRET,
          },
        }
      : {}),
    ...(env.TURNSTILE_SECRET_KEY
      ? { verifyCaptcha: turnstileVerifier(env.TURNSTILE_SECRET_KEY) }
      : {}),
    jobs: {
      async send(name, data, options) {
        await boss.send(name, data, {
          ...(options?.startAfterSeconds ? { startAfter: options.startAfterSeconds } : {}),
          ...(options?.singletonKey ? { singletonKey: options.singletonKey } : {}),
        });
      },
    },
  },
});

// Watchdog: the worker raises every other alert, but it can't report that it has stopped.
const watchdog =
  env.WORKER_WATCHDOG === 'true'
    ? setInterval(() => {
        void (async () => {
          try {
            const stale = await workerStaleAlert(sql);
            const toSend = await sql.begin((tx) =>
              syncAlerts(tx, stale ? [stale] : [], ['worker_stale']),
            );
            for (const a of toSend) {
              app.log.error({ alert: a.key }, a.title);
              await sendTelegram(
                { token: env.TELEGRAM_BOT_TOKEN, chatId: env.TELEGRAM_CHAT_ID },
                formatAlert(a),
              );
            }
          } catch (err) {
            app.log.warn({ err }, 'worker watchdog check failed');
          }
        })();
      }, 60_000)
    : null;
watchdog?.unref();

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  if (watchdog) clearInterval(watchdog);
  try {
    await app.close();
    await boss.stop({ graceful: true, timeout: 5000 });
    await sql.end({ timeout: 5 });
  } finally {
    process.exit(0);
  }
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ port: env.PORT, host: env.HOST });
app.log.info({ env: env.APP_ENV, version: env.APP_VERSION }, 'api started');
