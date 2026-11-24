import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withService, withUser } from './index';
import { startTestDatabase, type TestDatabase } from './testing';

let db: TestDatabase;
const ownerA = randomUUID();
const ownerB = randomUUID();
let orgA: string;
let orgB: string;

async function org(owner: string): Promise<string> {
  return withService(db.app, async (tx) => {
    const [o] = await tx<{ id: string }[]>`
      insert into callingagex.organizations (name, slug, created_by)
      values ('Org', ${'o-' + randomUUID().slice(0, 8)}, ${owner}) returning id`;
    await tx`insert into callingagex.org_members (org_id, user_id, role) values (${o!.id}, ${owner}, 'owner')`;
    await tx`insert into callingagex.org_settings (org_id) values (${o!.id})`;
    return o!.id;
  });
}

beforeAll(async () => {
  db = await startTestDatabase();
  orgA = await org(ownerA);
  orgB = await org(ownerB);
  await withService(db.app, async (tx) => {
    await tx`insert into callingagex.contacts (org_id, phone_e164, name) values (${orgA}, '+919876543210', 'Ravi')`;
    await tx`insert into callingagex.suppression_entries (org_id, phone_e164, reason, source) values
             (${orgA}, '+919811111111', 'opt_out', 'customer'), (null, '+919822222222', 'complaint', 'staff')`;
    await tx`insert into callingagex.contact_imports (org_id, file_name, column_mapping, raw_csv, created_by)
             values (${orgA}, 'leads.csv', '{}'::jsonb, 'secret,data', ${ownerA})`;
  });
}, 120_000);

afterAll(async () => {
  await db?.stop();
});

describe('calling data isolation', () => {
  it('contacts are per organization and unique per phone', async () => {
    const a = await withUser(
      db.app,
      ownerA,
      (tx) => tx`select phone_e164 from callingagex.contacts`,
    );
    expect(a.map((r) => r.phone_e164)).toEqual(['+919876543210']);
    const b = await withUser(db.app, ownerB, (tx) => tx`select 1 from callingagex.contacts`);
    expect(b).toHaveLength(0);
    await expect(
      withService(
        db.app,
        (tx) =>
          tx`insert into callingagex.contacts (org_id, phone_e164) values (${orgA}, '+919876543210')`,
      ),
    ).rejects.toThrow(/duplicate key/);
    // The same number can exist in another organization.
    await withService(
      db.app,
      (tx) =>
        tx`insert into callingagex.contacts (org_id, phone_e164) values (${orgB}, '+919876543210')`,
    );
  });

  it('customers see their own do-not-call entries but not the platform list', async () => {
    const rows = await withUser(
      db.app,
      ownerA,
      (tx) => tx`select phone_e164 from callingagex.suppression_entries`,
    );
    expect(rows.map((r) => r.phone_e164)).toEqual(['+919811111111']);
  });

  it('the raw uploaded file can never be read back by customers', async () => {
    const [imp] = await withUser(
      db.app,
      ownerA,
      (tx) => tx`select file_name from callingagex.contact_imports`,
    );
    expect(imp).toEqual({ file_name: 'leads.csv' });
    await expect(
      withUser(db.app, ownerA, (tx) => tx`select raw_csv from callingagex.contact_imports`),
    ).rejects.toThrow(/permission denied/);
  });

  it('internal call billing notes and dispatch state are not readable by customers', async () => {
    await expect(
      withUser(db.app, ownerA, (tx) => tx`select billing_note from callingagex.calls`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      withUser(db.app, ownerA, (tx) => tx`select 1 from callingagex.dispatch_chunks`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      withUser(db.app, ownerA, (tx) => tx`select 1 from callingagex.agent_lanes`),
    ).rejects.toThrow(/permission denied/);
  });

  it('a phone number can be in a campaign only once', async () => {
    await withService(db.app, async (tx) => {
      const [a] = await tx<{ id: string }[]>`
        insert into callingagex.agents (org_id, display_name, created_by) values (${orgA}, 'Agent', ${ownerA}) returning id`;
      const [c] = await tx<{ id: string }[]>`
        insert into callingagex.campaigns (org_id, agent_id, name, purpose, created_by)
        values (${orgA}, ${a!.id}, 'Diwali offers', 'service', ${ownerA}) returning id`;
      await tx`insert into callingagex.campaign_recipients (org_id, campaign_id, phone_e164) values (${orgA}, ${c!.id}, '+919876543210')`;
      await expect(
        tx`insert into callingagex.campaign_recipients (org_id, campaign_id, phone_e164) values (${orgA}, ${c!.id}, '+919876543210')`,
      ).rejects.toThrow(/duplicate key/);
    }).catch((err) => {
      if (!/duplicate key/.test((err as Error).message)) throw err;
    });
  });
});
