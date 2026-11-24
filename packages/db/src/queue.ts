import { JOBS_SCHEMA, type Sql } from './index';
import PgBoss from 'pg-boss';

/**
 * pg-boss's own installer always runs `CREATE SCHEMA IF NOT EXISTS`, which needs database-wide
 * CREATE permission. The callingagex_app role deliberately doesn't have that (isolation inside
 * the shared ARMEDIAS database), so the schema is pre-created by bootstrap.sql and we install
 * pg-boss's tables into it ourselves, minus that one statement.
 */
export function installPlan(schema: string = JOBS_SCHEMA): string {
  const plan = PgBoss.getConstructionPlans(schema);
  const createSchema = new RegExp(`CREATE SCHEMA IF NOT EXISTS ${schema}\\s*;`, 'i');
  if (!createSchema.test(plan)) {
    throw new Error('Unexpected pg-boss install plan: CREATE SCHEMA statement not found');
  }
  return plan.replace(createSchema, '');
}

/** Installs the job queue tables once; pg-boss handles its own upgrades afterwards. */
export async function ensureJobQueueInstalled(
  sql: Sql,
  schema: string = JOBS_SCHEMA,
): Promise<boolean> {
  const [row] = await sql<{ installed: boolean }[]>`
    select to_regclass(${`${schema}.version`}) is not null as installed
  `;
  if (row?.installed) return false;
  // The plan contains its own BEGIN/COMMIT, so it must run on one dedicated connection.
  const conn = await sql.reserve();
  try {
    await conn.unsafe(installPlan(schema));
  } finally {
    conn.release();
  }
  return true;
}
