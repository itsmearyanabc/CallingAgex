import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Sql } from './index';

/**
 * Calling Agex keeps its own migration history in `callingagex.schema_migrations`.
 * It deliberately does NOT use the Supabase CLI history table, which belongs to the whole
 * ARMEDIAS project and is shared with other apps.
 */

export interface MigrationFile {
  version: string;
  name: string;
  filename: string;
  checksum: string;
  sql: string;
}

export interface MigrationLogger {
  info(message: string): void;
}

const FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export function checksum(content: string): string {
  return createHash('sha256').update(content.replace(/\r\n/g, '\n')).digest('hex');
}

/** Validates names, rejects duplicates and returns migrations in version order. */
export function parseMigrationFiles(files: { filename: string; sql: string }[]): MigrationFile[] {
  const parsed = files
    .filter((file) => file.filename.endsWith('.sql'))
    .map((file) => {
      const match = FILE_PATTERN.exec(file.filename);
      if (!match) {
        throw new Error(
          `Invalid migration filename "${file.filename}" (expected NNNN_snake_case.sql)`,
        );
      }
      return {
        version: match[1]!,
        name: match[2]!,
        filename: file.filename,
        checksum: checksum(file.sql),
        sql: file.sql,
      };
    })
    .sort((a, b) => a.version.localeCompare(b.version));

  for (let i = 1; i < parsed.length; i++) {
    if (parsed[i]!.version === parsed[i - 1]!.version) {
      throw new Error(`Duplicate migration version ${parsed[i]!.version}`);
    }
  }
  return parsed;
}

export async function loadMigrations(dir: string): Promise<MigrationFile[]> {
  const names = (await readdir(dir)).filter((name) => name.endsWith('.sql'));
  const files = await Promise.all(
    names.map(async (filename) => ({
      filename,
      sql: await readFile(path.join(dir, filename), 'utf8'),
    })),
  );
  return parseMigrationFiles(files);
}

export interface AppliedMigration {
  version: string;
  checksum: string;
}

/** Returns migrations still to apply; throws if an applied migration was edited afterwards. */
export function pendingMigrations(
  all: MigrationFile[],
  applied: AppliedMigration[],
): MigrationFile[] {
  const appliedByVersion = new Map(applied.map((row) => [row.version, row.checksum]));
  for (const migration of all) {
    const recorded = appliedByVersion.get(migration.version);
    if (recorded && recorded !== migration.checksum) {
      throw new Error(
        `Migration ${migration.filename} was changed after it was applied. ` +
          'Never edit applied migrations; add a new one instead.',
      );
    }
  }
  return all.filter((migration) => !appliedByVersion.has(migration.version));
}

const LOCK_KEY = "hashtext('callingagex.migrations')";

/** Applies pending migrations, one transaction each, under an advisory lock. */
export async function migrate(sql: Sql, dir: string, log: MigrationLogger): Promise<string[]> {
  const all = await loadMigrations(dir);
  const conn = await sql.reserve();
  try {
    await conn.unsafe(`select pg_advisory_lock(${LOCK_KEY})`);
    await conn.unsafe(`
      create table if not exists callingagex.schema_migrations (
        version    text primary key,
        name       text not null,
        checksum   text not null,
        applied_at timestamptz not null default now()
      )
    `);
    const applied = await conn<AppliedMigration[]>`
      select version, checksum from callingagex.schema_migrations
    `;
    const pending = pendingMigrations(all, applied);
    if (pending.length === 0) {
      log.info('Database is up to date.');
    }
    for (const migration of pending) {
      log.info(`Applying ${migration.filename} ...`);
      await conn.unsafe('begin');
      try {
        await conn.unsafe(migration.sql);
        await conn`
          insert into callingagex.schema_migrations (version, name, checksum)
          values (${migration.version}, ${migration.name}, ${migration.checksum})
        `;
        await conn.unsafe('commit');
      } catch (err) {
        await conn.unsafe('rollback');
        throw new Error(`Migration ${migration.filename} failed: ${(err as Error).message}`);
      }
    }
    return pending.map((migration) => migration.filename);
  } finally {
    await conn.unsafe(`select pg_advisory_unlock(${LOCK_KEY})`).catch(() => {});
    conn.release();
  }
}

export async function migrationStatus(
  sql: Sql,
  dir: string,
): Promise<{ applied: string[]; pending: string[] }> {
  const all = await loadMigrations(dir);
  const exists = await sql<{ exists: boolean }[]>`
    select to_regclass('callingagex.schema_migrations') is not null as exists
  `;
  const applied = exists[0]?.exists
    ? await sql<AppliedMigration[]>`select version, checksum from callingagex.schema_migrations`
    : [];
  const pending = pendingMigrations(all, applied);
  return {
    applied: all.filter((m) => !pending.includes(m)).map((m) => m.filename),
    pending: pending.map((m) => m.filename),
  };
}
