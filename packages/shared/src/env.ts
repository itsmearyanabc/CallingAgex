import { z } from 'zod';

export class EnvError extends Error {
  override name = 'EnvError';
}

/**
 * Validates environment variables against a zod schema.
 * Throws an EnvError listing every problem so a misconfigured service refuses to start.
 * Values are never echoed back, only the variable names.
 */
export function parseEnv<T extends z.ZodTypeAny>(
  schema: T,
  source: Record<string, string | undefined> = process.env,
): z.infer<T> {
  const result = schema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new EnvError(`Invalid environment configuration:\n${issues}`);
  }
  return result.data;
}

export const logLevelSchema = z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']);

/** Variables every Calling Agex service understands. */
export const commonEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_ENV: z.enum(['local', 'staging', 'production']).default('local'),
  APP_VERSION: z.string().min(1).max(100).default('dev'),
  LOG_LEVEL: logLevelSchema.default('info'),
});

/** Postgres connection string (postgres:// or postgresql://). */
export const postgresUrlSchema = z
  .string()
  .url()
  .refine((value) => /^postgres(ql)?:\/\//.test(value), 'must be a postgres:// connection string');
