/**
 * Throwaway Postgres for tests: starts a private Postgres 17 cluster in a temp folder, applies
 * the same bootstrap.sql and migrations as production, and deletes everything on stop().
 * Never connects to the real ARMEDIAS database.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import postgres from 'postgres';
import { createSql, migrate, type Sql } from './index';

const here = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = path.resolve(here, '../migrations');
const BOOTSTRAP_SQL = path.resolve(here, '../bootstrap/bootstrap.sql');

export interface TestDatabase {
  adminUrl: string;
  appUrl: string;
  /** Pool connected as callingagex_app (like the real API). */
  app: Sql;
  /** Pool connected as the cluster superuser (for test setup only). */
  admin: Sql;
  stop(): Promise<void>;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

export async function startTestDatabase(): Promise<TestDatabase> {
  const dir = await mkdtemp(path.join(tmpdir(), 'agex-test-pg-'));
  const port = await freePort();
  const pg = new EmbeddedPostgres({
    databaseDir: dir,
    user: 'postgres',
    password: 'postgres',
    port,
    persistent: false,
    onLog: () => {},
    onError: () => {},
  });
  await pg.initialise();
  await pg.start();

  const adminUrl = `postgresql://postgres:postgres@127.0.0.1:${port}/postgres`;
  const appUrl = `postgresql://callingagex_app:test@127.0.0.1:${port}/postgres`;
  const admin = postgres(adminUrl, { max: 2, onnotice: () => {} });

  // Supabase keeps extensions in their own schema; mirror that.
  await admin.unsafe('create schema if not exists extensions');
  await admin.unsafe(await readFile(BOOTSTRAP_SQL, 'utf8'));
  await admin.unsafe(`alter role callingagex_app with password 'test'`);

  const app = createSql(appUrl, { appName: 'agex-test', max: 4 });
  await migrate(app, MIGRATIONS_DIR, { info: () => {} });

  return {
    adminUrl,
    appUrl,
    app,
    admin,
    async stop() {
      await app.end({ timeout: 5 });
      await admin.end({ timeout: 5 });
      await pg.stop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
