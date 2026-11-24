import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { createSql, migrate, migrationStatus } from './index';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(here, '../migrations');
const BOOTSTRAP_SQL = path.resolve(here, '../bootstrap/bootstrap.sql');
const LOCAL_APP_PASSWORD = 'callingagex_local_only';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`Missing ${name}. Set it in packages/db/.env or the environment.`);
    process.exit(1);
  }
  return value;
}

function isLocal(url: string): boolean {
  const host = new URL(url).hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

async function main(): Promise<void> {
  const command = process.argv[2];
  const log = { info: (message: string) => console.log(message) };

  if (command === 'migrate' || command === 'status') {
    // Must be the callingagex_app role, so a migration can never touch ARMEDIAS tables.
    const url = requireEnv('MIGRATION_DATABASE_URL');
    const sql = createSql(url, { appName: 'agex-migrate', max: 1 });
    try {
      const [who] = await sql<{ user: string }[]>`select current_user as user`;
      if (who?.user !== 'callingagex_app') {
        console.error(
          `Refusing to run: connected as "${who?.user}". Migrations must run as callingagex_app.`,
        );
        process.exit(1);
      }
      if (command === 'migrate') {
        const applied = await migrate(sql, MIGRATIONS_DIR, log);
        console.log(`Done. Applied ${applied.length} migration(s).`);
      } else {
        const status = await migrationStatus(sql, MIGRATIONS_DIR);
        console.log(`Applied: ${status.applied.length}, pending: ${status.pending.length}`);
        for (const name of status.pending) console.log(`  pending  ${name}`);
      }
    } finally {
      await sql.end({ timeout: 5 });
    }
    return;
  }

  if (command === 'bootstrap-local') {
    // Local Supabase only. On the real ARMEDIAS project, run bootstrap.sql in the SQL editor.
    const url = requireEnv('LOCAL_ADMIN_DATABASE_URL');
    if (!isLocal(url)) {
      console.error('bootstrap-local only runs against localhost.');
      process.exit(1);
    }
    const sql = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await sql.unsafe(await readFile(BOOTSTRAP_SQL, 'utf8'));
      await sql.unsafe(`alter role callingagex_app with password '${LOCAL_APP_PASSWORD}'`);
      console.log('Local bootstrap complete. App role: callingagex_app / callingagex_local_only');
    } finally {
      await sql.end({ timeout: 5 });
    }
    return;
  }

  console.error('Usage: cli.ts <migrate|status|bootstrap-local>');
  process.exit(2);
}

main().catch((err: unknown) => {
  console.error((err as Error).message);
  process.exit(1);
});
