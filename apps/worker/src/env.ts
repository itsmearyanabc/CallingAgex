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
});

export type WorkerEnv = z.infer<typeof workerEnvSchema>;
