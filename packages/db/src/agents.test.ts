import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withService, withUser } from './index';
import { startTestDatabase, type TestDatabase } from './testing';

let db: TestDatabase;
const ownerA = randomUUID();
const ownerB = randomUUID();
let orgA: string;
let orgB: string;
let agentA: string;

async function org(owner: string, name: string): Promise<string> {
  return withService(db.app, async (tx) => {
    const [o] = await tx<{ id: string }[]>`
      insert into callingagex.organizations (name, slug, created_by)
      values (${name}, ${'o-' + randomUUID().slice(0, 8)}, ${owner}) returning id`;
    await tx`insert into callingagex.org_members (org_id, user_id, role) values (${o!.id}, ${owner}, 'owner')`;
    await tx`insert into callingagex.org_settings (org_id) values (${o!.id})`;
    return o!.id;
  });
}

async function status(agent: string): Promise<string> {
  const [r] = await db.app<{ s: string }[]>`select callingagex.refresh_agent_status(${agent}) as s`;
  return r!.s;
}

beforeAll(async () => {
  db = await startTestDatabase();
  orgA = await org(ownerA, 'Alpha');
  orgB = await org(ownerB, 'Beta');
  agentA = await withService(db.app, async (tx) => {
    const [a] = await tx<{ id: string }[]>`
      insert into callingagex.agents (org_id, display_name, created_by)
      values (${orgA}, 'Priya', ${ownerA}) returning id`;
    const [v] = await tx<{ id: string }[]>`
      insert into callingagex.agent_versions (agent_id, org_id, version_no, config, created_by)
      values (${a!.id}, ${orgA}, 1, ${tx.json({ display_name: 'Priya' })}, ${ownerA}) returning id`;
    await tx`update callingagex.agents set draft_version_id = ${v!.id} where id = ${a!.id}`;
    return a!.id;
  });
}, 120_000);

afterAll(async () => {
  await db?.stop();
});

describe('agent status is derived from versions', () => {
  it('walks draft → submitted → in setup → live → update pending → paused → archived', async () => {
    expect(await status(agentA)).toBe('draft');
    const [v1] = await db.app<
      { id: string }[]
    >`select draft_version_id as id from callingagex.agents where id = ${agentA}`;
    await db.app`update callingagex.agent_versions set status = 'submitted' where id = ${v1!.id}`;
    await db.app`update callingagex.agents set pending_version_id = ${v1!.id}, draft_version_id = null where id = ${agentA}`;
    expect(await status(agentA)).toBe('submitted');
    await db.app`update callingagex.agent_versions set status = 'in_setup' where id = ${v1!.id}`;
    expect(await status(agentA)).toBe('in_setup');
    await db.app`update callingagex.agent_versions set status = 'live' where id = ${v1!.id}`;
    await db.app`update callingagex.agents set live_version_id = ${v1!.id}, pending_version_id = null where id = ${agentA}`;
    expect(await status(agentA)).toBe('live');

    const [v2] = await db.app<{ id: string }[]>`
      insert into callingagex.agent_versions (agent_id, org_id, version_no, config, status, created_by)
      values (${agentA}, ${orgA}, 2, '{}'::jsonb, 'submitted', ${ownerA}) returning id`;
    await db.app`update callingagex.agents set pending_version_id = ${v2!.id} where id = ${agentA}`;
    expect(await status(agentA)).toBe('update_pending');
    await db.app`update callingagex.agents set paused_reason = 'customer' where id = ${agentA}`;
    expect(await status(agentA)).toBe('paused');
    await db.app`update callingagex.agents set paused_reason = null, pending_version_id = null where id = ${agentA}`;
    expect(await status(agentA)).toBe('live');
  });
});

describe('agent visibility (RLS)', () => {
  beforeAll(async () => {
    await withService(
      db.app,
      (tx) => tx`
      insert into callingagex.provider_agents
        (provider_account_id, external_agent_id, org_id, agent_id, state, phone_number, linked_at)
      select id, 'ext-secret-123', ${orgA}, ${agentA}, 'live', '+918000000001', now()
      from callingagex.provider_accounts where provider_code = 'humanawaaz'`,
    );
  });

  it('customers see their own agents only', async () => {
    const mine = await withUser(db.app, ownerA, (tx) => tx`select id from callingagex.agents`);
    expect(mine.map((r) => r.id)).toEqual([agentA]);
    const theirs = await withUser(db.app, ownerB, (tx) => tx`select id from callingagex.agents`);
    expect(theirs).toHaveLength(0);
    const versions = await withUser(
      db.app,
      ownerB,
      (tx) => tx`select id from callingagex.agent_versions`,
    );
    expect(versions).toHaveLength(0);
  });

  it('customers can see the caller number but never the provider agent id', async () => {
    const [row] = await withUser(
      db.app,
      ownerA,
      (tx) => tx`
      select state, phone_number from callingagex.provider_agents where agent_id = ${agentA}`,
    );
    expect(row).toEqual({ state: 'live', phone_number: '+918000000001' });
    await expect(
      withUser(
        db.app,
        ownerA,
        (tx) => tx`select external_agent_id from callingagex.provider_agents`,
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      withUser(db.app, ownerA, (tx) => tx`select * from callingagex.provider_agents`),
    ).rejects.toThrow(/permission denied/);
    const otherOrg = await withUser(
      db.app,
      ownerB,
      (tx) => tx`select id from callingagex.provider_agents`,
    );
    expect(otherOrg).toHaveLength(0);
  });

  it('customers cannot read the setup queue, provider accounts or API logs', async () => {
    for (const table of [
      'agent_setup_tasks',
      'provider_accounts',
      'provider_api_log',
      'provider_pool_entries',
      'platform_flags',
    ]) {
      await expect(
        withUser(db.app, ownerA, (tx) => tx.unsafe(`select 1 from callingagex.${table}`)),
      ).rejects.toThrow(/permission denied/);
    }
  });

  it('customers cannot change agents directly in the database', async () => {
    await expect(
      withUser(
        db.app,
        ownerA,
        (tx) => tx`update callingagex.agents set status = 'live' where id = ${agentA}`,
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('one provider agent can only be linked to one Calling Agex agent', async () => {
    const [b] = await withService(
      db.app,
      (tx) => tx<{ id: string }[]>`
      insert into callingagex.agents (org_id, display_name, created_by) values (${orgB}, 'Ravi', ${ownerB}) returning id`,
    );
    await expect(
      withService(
        db.app,
        (tx) => tx`
        update callingagex.provider_agents set agent_id = ${b!.id}, org_id = ${orgB}
        where external_agent_id = 'ext-secret-123' and agent_id is null`,
      ),
    ).resolves.toBeDefined(); // no row matches: already linked
    await expect(
      withService(
        db.app,
        (tx) => tx`
        insert into callingagex.provider_agents (provider_account_id, external_agent_id, org_id, agent_id)
        select id, 'ext-secret-123', ${orgB}, ${b!.id} from callingagex.provider_accounts where provider_code = 'humanawaaz'`,
      ),
    ).rejects.toThrow(/duplicate key/);
  });

  it('templates are seeded and readable', async () => {
    const t = await withUser(
      db.app,
      ownerA,
      (tx) => tx`select use_case from callingagex.agent_templates order by sort_order`,
    );
    expect(t.map((r) => r.use_case)).toEqual([
      'lead_qualification',
      'appointment_reminder',
      'payment_reminder',
      'feedback_survey',
    ]);
  });
});
