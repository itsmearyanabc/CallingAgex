import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { notify, withService, withUser } from './index';
import { startTestDatabase, type TestDatabase } from './testing';

let db: TestDatabase;
const owner = randomUUID();
const viewer = randomUUID();
let orgId: string;
let paId: string;

beforeAll(async () => {
  db = await startTestDatabase();
  await withService(db.app, async (tx) => {
    const [o] = await tx<{ id: string }[]>`
      insert into callingagex.organizations (name, slug, created_by) values ('Stats', ${'s-' + randomUUID().slice(0, 8)}, ${owner}) returning id`;
    orgId = o!.id;
    await tx`insert into callingagex.org_members (org_id, user_id, role) values (${orgId}, ${owner}, 'owner'), (${orgId}, ${viewer}, 'viewer')`;
    const [pa] = await tx<{ id: string }[]>`
      insert into callingagex.provider_agents (provider_account_id, external_agent_id)
      select id, 'stats-ext' from callingagex.provider_accounts where provider_code = 'humanawaaz' returning id`;
    paId = pa!.id;
  });
}, 120_000);

afterAll(async () => {
  await db?.stop();
});

async function call(status: string, at: string, duration: number | null, billed = 0) {
  await db.app`
    insert into callingagex.calls (org_id, provider_account_id, provider_agent_id, provider_call_id, origin, to_number,
      status, duration_seconds, billed_minutes, billing_state, provider_created_at)
    select ${orgId}, provider_account_id, id, ${randomUUID()}, 'orphan', '+919800000000', ${status}, ${duration}, ${billed},
           'review', ${at}::timestamptz
    from callingagex.provider_agents where id = ${paId}`;
}

describe('call stats rollup', () => {
  it('buckets calls by India-time hour and stays exact on updates', async () => {
    await call('answered', '2026-11-23T05:35:00Z', 125, 3); // 11:05 IST
    await call('no_answer', '2026-11-23T05:50:00Z', null); // 11:20 IST
    await call('busy', '2026-11-23T06:40:00Z', null); // 12:10 IST
    const rows = await db.app`
      select to_char(hour_ist, 'HH24:MI') as hour, attempted, answered, no_answer, busy, talk_seconds, billed_minutes
      from callingagex.call_stats_hourly where org_id = ${orgId} order by hour_ist`;
    expect(rows).toEqual([
      {
        hour: '11:00',
        attempted: 2,
        answered: 1,
        no_answer: 1,
        busy: 0,
        talk_seconds: '125',
        billed_minutes: '3',
      },
      {
        hour: '12:00',
        attempted: 1,
        answered: 0,
        no_answer: 0,
        busy: 1,
        talk_seconds: '0',
        billed_minutes: '0',
      },
    ]);
    await db.app`update callingagex.calls set billed_minutes = 4 where billed_minutes = 3 and org_id = ${orgId}`;
    const [r] =
      await db.app`select billed_minutes from callingagex.call_stats_hourly where org_id = ${orgId} and answered = 1`;
    expect(r!.billed_minutes).toBe('4');
  });

  it('customers read only their own stats', async () => {
    const mine = await withUser(
      db.app,
      viewer,
      (tx) => tx`select 1 from callingagex.call_stats_hourly`,
    );
    expect(mine).toHaveLength(2);
    const other = await withUser(
      db.app,
      randomUUID(),
      (tx) => tx`select 1 from callingagex.call_stats_hourly`,
    );
    expect(other).toHaveLength(0);
  });
});

describe('notifications', () => {
  it('respect the minimum role and per-person targeting', async () => {
    await notify(db.app, {
      orgId,
      type: 'billing.low_balance',
      title: 'Low balance',
      minRole: 'admin',
    });
    await notify(db.app, { orgId, type: 'agent.live', title: 'Agent live' });
    await notify(db.app, { orgId, userId: owner, type: 'import.done', title: 'Import finished' });
    const forViewer = await withUser(
      db.app,
      viewer,
      (tx) => tx`select title from callingagex.notifications order by created_at`,
    );
    expect(forViewer.map((n) => n.title)).toEqual(['Agent live']);
    const forOwner = await withUser(
      db.app,
      owner,
      (tx) => tx`select title from callingagex.notifications`,
    );
    expect(forOwner).toHaveLength(3);
  });
});
