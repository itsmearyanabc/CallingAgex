import { randomUUID } from 'node:crypto';
import { startTestDatabase, type TestDatabase } from '@agex/db/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  checkWalletInvariants,
  dailySummary,
  expireHolds,
  retentionPurge,
  staffAlerts,
} from './jobs';

let db: TestDatabase;
const log = { info: vi.fn(), error: vi.fn() };

beforeAll(async () => {
  db = await startTestDatabase();
}, 120_000);

afterAll(async () => {
  await db?.stop();
});

describe('billing jobs', () => {
  it('expireHolds releases holds past their expiry', async () => {
    const [org] = await db.app<{ id: string }[]>`
      insert into callingagex.organizations (name, slug, created_by)
      values ('Jobs Org', ${'jobs-' + randomUUID().slice(0, 8)}, ${randomUUID()}) returning id`;
    await db.app`select callingagex.credit_minutes(${org!.id}, 'grant', 20, 0, null, ${randomUUID()},
                 'grant_credit', 'system', null, 'test')`;
    await db.app`select callingagex.reserve_minutes(${org!.id}, 5, 'test_call', null, ${randomUUID()},
                 interval '-1 second')`;
    expect(await expireHolds(db.app, log)).toBe(1);
    const [w] =
      await db.app`select available_minutes, held_minutes from callingagex.wallets where org_id = ${org!.id}`;
    expect(w).toEqual({ available_minutes: 20, held_minutes: 0 });
  });

  it('checkWalletInvariants reports ok, and logs an error when a wallet is tampered with', async () => {
    expect(await checkWalletInvariants(db.app, log)).toEqual([]);
    await db.admin`update callingagex.wallets set available_minutes = available_minutes + 1`;
    const problems = await checkWalletInvariants(db.app, log);
    expect(problems.length).toBeGreaterThan(0);
    expect(log.error).toHaveBeenCalled();
  });
});

describe('staff jobs', () => {
  it('staffAlerts stores new problems and sends each one once', async () => {
    const send = vi.fn(async () => true);
    const target = { token: 't', chatId: 'c' };
    // The wallet tampered with above, and no worker heartbeat, are both critical.
    const sent = await staffAlerts(db.app, target, log, send);
    expect(sent).toBeGreaterThanOrEqual(2);
    const texts = send.mock.calls.map((c) => (c as unknown[])[1] as string);
    expect(texts.some((t) => t.includes('Wallet check failed'))).toBe(true);
    expect(texts.some((t) => t.includes('Worker has never reported in'))).toBe(true);
    send.mockClear();
    expect(await staffAlerts(db.app, target, log, send)).toBe(0);
    expect(send).not.toHaveBeenCalled();
    const open = await db.app`select key from callingagex.staff_alerts where resolved_at is null`;
    expect(open.map((a) => a.key)).toEqual(
      expect.arrayContaining(['wallet_invariants', 'worker_stale']),
    );
  });

  it('dailySummary covers yesterday and is sent', async () => {
    const send = vi.fn(async () => true);
    const text = await dailySummary(
      db.app,
      { token: 't', chatId: 'c' },
      log,
      send,
      new Date('2026-11-23T04:00:00Z'),
    );
    expect(text).toContain('2026-11-22');
    expect(text).toContain('Revenue sold ₹0');
    expect(text).toMatch(/critical alert/);
    expect(send).toHaveBeenCalledOnce();
  });

  it('retentionPurge clears old transcripts but keeps recent ones and summaries', async () => {
    const [org] = await db.app<{ id: string }[]>`
      insert into callingagex.organizations (name, slug, created_by)
      values ('Retention', ${'ret-' + randomUUID().slice(0, 8)}, ${randomUUID()}) returning id`;
    await db.app`insert into callingagex.org_settings (org_id, transcript_retention_days) values (${org!.id}, 30)`;
    const [pa] = await db.app<{ id: string }[]>`
      insert into callingagex.provider_agents (provider_account_id, external_agent_id)
      select id, ${'ret-' + randomUUID().slice(0, 6)} from callingagex.provider_accounts where provider_code = 'humanawaaz' returning id`;
    for (const days of [45, 5]) {
      await db.app`
        insert into callingagex.calls (org_id, provider_account_id, provider_agent_id, provider_call_id, origin,
          to_number, status, duration_seconds, billing_state, provider_created_at, summary, transcript, transcript_state)
        select ${org!.id}, provider_account_id, id, ${randomUUID()}, 'orphan', '+919800000000', 'answered', 60,
               'internal', now() - make_interval(days => ${days}), 'Summary kept', 'Agent: hello', 'available'
        from callingagex.provider_agents where id = ${pa!.id}`;
    }
    expect(await retentionPurge(db.app, log)).toBe(1);
    const rows = await db.app`
      select transcript_state, transcript is null as cleared, summary from callingagex.calls
      where org_id = ${org!.id} order by provider_created_at`;
    expect(rows).toEqual([
      { transcript_state: 'purged', cleared: true, summary: 'Summary kept' },
      { transcript_state: 'available', cleared: false, summary: 'Summary kept' },
    ]);
  });
});
