import { commonEnvSchema, postgresUrlSchema } from '@agex/shared';
import { z } from 'zod';

export const apiEnvSchema = commonEnvSchema.extend({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  HOST: z.string().default('0.0.0.0'),
  /** Connects as the callingagex_app role in the shared ARMEDIAS Supabase project. */
  DATABASE_URL: postgresUrlSchema,
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(10).default(5),
  /** Public URL of the web app (invitation links, auth redirects). */
  APP_URL: z.string().url(),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(120),
  SUPABASE_URL: z.string().url(),
  SUPABASE_JWKS_URL: z.string().url(),
  /** Server-only key for the Auth admin API (staff invites, MFA resets). Never sent to browsers. */
  SUPABASE_SECRET_KEY: z.string().min(20),
  /** Razorpay (online payments). All three are needed to turn "Pay online" on. */
  RAZORPAY_KEY_ID: z
    .string()
    .regex(/^rzp_(test|live)_/)
    .optional(),
  RAZORPAY_KEY_SECRET: z.string().min(10).optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().min(8).optional(),
  /** Plivo (voice). The auth token verifies Plivo callbacks; calls are placed by the worker. */
  PLIVO_AUTH_TOKEN: z.string().min(10).optional(),
  /** Voice gateway WebSocket URL, and the secret shared with it to sign stream URLs. */
  VOICE_STREAM_URL: z
    .string()
    .regex(/^wss?:\/\//)
    .optional(),
  VOICE_STREAM_SECRET: z.string().min(32).optional(),
  /** CNAME target for reseller custom domains (the Cloudflare for SaaS fallback origin). */
  CUSTOM_DOMAIN_TARGET: z.string().min(3).max(200).optional(),
  /** Cloudflare Turnstile secret for public forms (contact). Optional. */
  TURNSTILE_SECRET_KEY: z.string().min(1).optional(),
  /** Worker-down alerts (the worker can't report its own death). Optional. */
  TELEGRAM_BOT_TOKEN: z.string().min(1).optional(),
  TELEGRAM_CHAT_ID: z.string().min(1).optional(),
  /** Set to 'false' to disable the worker watchdog (e.g. in local development without a worker). */
  WORKER_WATCHDOG: z.enum(['true', 'false']).default('true'),
});

export type ApiEnv = z.infer<typeof apiEnvSchema>;
