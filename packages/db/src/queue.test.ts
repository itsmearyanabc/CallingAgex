import { describe, expect, it } from 'vitest';
import { installPlan } from './queue';

describe('installPlan', () => {
  const plan = installPlan('callingagex_jobs');

  it('does not try to create the schema (no database-wide CREATE needed)', () => {
    expect(plan).not.toMatch(/CREATE SCHEMA/i);
  });

  it('still creates the queue objects, only inside callingagex_jobs', () => {
    const created = [
      ...plan.matchAll(/CREATE\s+(?:TABLE|TYPE|INDEX|FUNCTION)\s+(?:\w+\s+ON\s+)?([\w.]+)/gi),
    ];
    expect(created.length).toBeGreaterThan(3);
    const tablesAndTypes = [...plan.matchAll(/CREATE\s+(?:TABLE|TYPE)\s+([\w.]+)/gi)].map(
      (m) => m[1],
    );
    for (const name of tablesAndTypes) {
      expect(name).toMatch(/^callingagex_jobs\./);
    }
  });

  it('never touches the public schema', () => {
    expect(plan).not.toMatch(/\bpublic\./i);
  });
});
