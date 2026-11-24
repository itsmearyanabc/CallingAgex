import postgres from 'postgres';

export type Sql = postgres.Sql;

/** Every Calling Agex object lives in these schemas inside the shared ARMEDIAS database. */
export const APP_SCHEMA = 'callingagex';
export const JOBS_SCHEMA = 'callingagex_jobs';

export interface SqlOptions {
  appName: string;
  max?: number;
}

/**
 * Creates a connection pool. Connect as the dedicated `callingagex_app` role, which can only
 * touch the Calling Agex schemas — never as the `postgres` superuser of the ARMEDIAS project.
 */
export function createSql(url: string, options: SqlOptions): Sql {
  return postgres(url, {
    max: options.max ?? 5,
    idle_timeout: 30,
    connect_timeout: 10,
    // Safe with Supabase's pooler in either session or transaction mode.
    prepare: false,
    connection: { application_name: options.appName },
    onnotice: () => {},
  });
}

export async function withTimeout<T>(
  work: PromiseLike<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  try {
    return await Promise.race([Promise.resolve(work), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function pingDb(sql: Sql, timeoutMs = 2000): Promise<void> {
  await withTimeout(sql`select 1`, timeoutMs, 'database ping timed out');
}

/** Seconds since the most recent worker heartbeat, or null if no worker has ever reported. */
export async function workerHeartbeatAgeSeconds(sql: Sql): Promise<number | null> {
  const rows = await sql<{ age: number | null }[]>`
    select extract(epoch from now() - max(last_beat_at))::float8 as age
    from callingagex.worker_heartbeats
  `;
  return rows[0]?.age ?? null;
}

export async function recordHeartbeat(sql: Sql, workerId: string, version: string): Promise<void> {
  await sql`
    insert into callingagex.worker_heartbeats (worker_id, last_beat_at, version)
    values (${workerId}, now(), ${version})
    on conflict (worker_id) do update
      set last_beat_at = excluded.last_beat_at,
          version = excluded.version
  `;
}

export type Tx = postgres.TransactionSql;

/**
 * Runs `fn` in a transaction as the RLS-restricted callingagex_user role, with the request's
 * user id set, so Postgres row-level security decides what the user can see and change.
 * Use this for every customer request.
 */
export async function withUser<T>(
  sql: Sql,
  userId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const result = await sql.begin(async (tx) => {
    await tx`select set_config('callingagex.user_id', ${userId}, true)`;
    await tx.unsafe('set local role callingagex_user');
    return fn(tx);
  });
  return result as T;
}

/**
 * Runs `fn` in a transaction as callingagex_app (no RLS). Only for: the admin API after the staff
 * check, the worker, and server-side flows that act on behalf of the system (e.g. onboarding,
 * accepting an invitation). Never call it from a customer route with user-controlled ids.
 */
export async function withService<T>(sql: Sql, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const result = await sql.begin((tx) => fn(tx));
  return result as T;
}

export * from './migrate';
export * from './queue';
export * from './notify';
export * from './metrics';
export * from './payments';
