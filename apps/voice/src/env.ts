import { commonEnvSchema, postgresUrlSchema } from '@agex/shared';
import { z } from 'zod';

export const voiceEnvSchema = commonEnvSchema.extend({
  /** callingagex_app role (direct connection). */
  DATABASE_URL: postgresUrlSchema,
  VOICE_PORT: z.coerce.number().int().min(1).max(65535).default(4300),
  VOICE_HOST: z.string().default('0.0.0.0'),
  /** Same value as the API's VOICE_STREAM_SECRET: proves a stream belongs to a call we placed. */
  VOICE_STREAM_SECRET: z.string().min(32),
  ANTHROPIC_API_KEY: z.string().min(10),
  SARVAM_API_KEY: z.string().min(10),
  SARVAM_VOICE_FEMALE: z.string().min(2).optional(),
  SARVAM_VOICE_MALE: z.string().min(2).optional(),
  /** Longest call the agent will hold, in seconds. */
  VOICE_MAX_CALL_SECONDS: z.coerce.number().int().min(60).max(3600).default(600),
});
