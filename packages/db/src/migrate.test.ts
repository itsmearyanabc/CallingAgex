import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checksum, loadMigrations, parseMigrationFiles, pendingMigrations } from './migrate';

describe('parseMigrationFiles', () => {
  it('sorts by version and ignores non-sql files', () => {
    const result = parseMigrationFiles([
      { filename: '0002_second.sql', sql: 'select 2;' },
      { filename: 'README.md', sql: '' },
      { filename: '0001_first.sql', sql: 'select 1;' },
    ]);
    expect(result.map((m) => m.filename)).toEqual(['0001_first.sql', '0002_second.sql']);
  });

  it('rejects bad names and duplicate versions', () => {
    expect(() => parseMigrationFiles([{ filename: 'first.sql', sql: '' }])).toThrow(/Invalid/);
    expect(() =>
      parseMigrationFiles([
        { filename: '0001_a.sql', sql: '' },
        { filename: '0001_b.sql', sql: '' },
      ]),
    ).toThrow(/Duplicate/);
  });

  it('normalises line endings in checksums', () => {
    expect(checksum('a\r\nb')).toBe(checksum('a\nb'));
  });
});

describe('pendingMigrations', () => {
  const all = parseMigrationFiles([
    { filename: '0001_first.sql', sql: 'select 1;' },
    { filename: '0002_second.sql', sql: 'select 2;' },
  ]);

  it('returns only unapplied migrations', () => {
    const pending = pendingMigrations(all, [{ version: '0001', checksum: all[0]!.checksum }]);
    expect(pending.map((m) => m.version)).toEqual(['0002']);
  });

  it('refuses when an applied migration was edited', () => {
    expect(() => pendingMigrations(all, [{ version: '0001', checksum: 'different' }])).toThrow(
      /changed after it was applied/,
    );
  });
});

describe('repository migrations', () => {
  it('only touch the Calling Agex schemas', async () => {
    const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
    const migrations = await loadMigrations(dir);
    expect(migrations.length).toBeGreaterThan(0);
    for (const migration of migrations) {
      // Every table/function/type created must be schema-qualified with callingagex.
      const created = migration.sql.matchAll(
        /create\s+(?:or\s+replace\s+)?(?:table|function|type|view|sequence)\s+(?:if\s+not\s+exists\s+)?([a-z_."]+)/gi,
      );
      for (const match of created) {
        expect(match[1], `${migration.filename}: ${match[0]}`).toMatch(/^callingagex\./);
      }
      expect(migration.sql).not.toMatch(/\bpublic\./i);
    }
  });
});
