import { hostname } from 'node:os';
import { commonEnvSchema, postgresUrlSchema } from '@agex/shared';
import { z } from 'zod';

export const workerEnvSchema = commonEnvSchema.extend({
  /**
   * callingagex_app role. pg-boss needs a session-mode connection: use the direct
   * connection or the Supabase *session* pooler (port 5432), not the transaction pooler.
   */
  DATABASE_URL: postgresUrlSchema,
  WORKER_ID: z.string().min(1).max(200).default(hostname()),
  HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(1000).default(30_000),
  /** Voice provider. Only the worker ever holds this key. Missing = provider calls are skipped. */
  HUMANAWAAZ_API_KEY: z.string().min(1).optional(),
  /** Override for local demos / tests (the fake provider). */
  HUMANAWAAZ_BASE_URL: z.string().url().optional(),
  /** Staff alerts and the daily summary go to this Telegram chat. Optional. */
  TELEGRAM_BOT_TOKEN: z.string().min(1).optional(),
  TELEGRAM_CHAT_ID: z.string().min(1).optional(),
  /** Razorpay keys, for the payment reconciliation job only. Optional. */
  RAZORPAY_KEY_ID: z
    .string()
    .regex(/^rzp_(test|live)_/)
    .optional(),
  RAZORPAY_KEY_SECRET: z.string().min(10).optional(),
  /** Plivo telephony for our own voice engine. All of ID, token, number and URL turn the dialer on. */
  PLIVO_AUTH_ID: z.string().min(10).optional(),
  PLIVO_AUTH_TOKEN: z.string().min(10).optional(),
  /** Caller ID: a number rented on the Plivo account, E.164 (e.g. +918012345678). */
  PLIVO_NUMBER: z
    .string()
    .regex(/^\+[1-9][0-9]{6,14}$/)
    .optional(),
  /** Public origin Plivo calls back (same host as the app), e.g. https://callingagex.armedias.com */
  PUBLIC_BASE_URL: z.string().url().optional(),
  /** Plivo account limits: new calls per second, and calls live at once. */
  VOICE_CPS: z.coerce.number().int().min(1).max(50).default(2),
  VOICE_MAX_CONCURRENT: z.coerce.number().int().min(1).max(500).default(20),
  // Post-call summaries (Claude). Without a key, calls keep the agent's own notes.
  ANTHROPIC_API_KEY: z.string().min(10).optional(),
  // Our real cost per call, for margin reports (estimates; adjust from real vendor bills).
  COST_TELEPHONY_PAISE_PER_MIN: z.coerce.number().min(0).default(60),
  COST_PROVIDER_CURRENCY: z.enum(['INR', 'USD']).default('USD'),
  COST_STT_PAISE_PER_HOUR: z.coerce.number().min(0).default(3000),
  COST_TTS_PAISE_PER_10K_CHARS: z.coerce.number().min(0).default(1500),
  COST_USD_INR: z.coerce.number().min(1).default(85),
});

export type WorkerEnv = z.infer<typeof workerEnvSchema>;
