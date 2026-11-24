import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withService, withUser } from './index';
import { startTestDatabase, type TestDatabase } from './testing';

/**
 * Tenant isolation: proves with a real Postgres that row-level security keeps every
 * organization's data invisible and immutable to users of other organizations.
 */

let db: TestDatabase;
const ownerA = randomUUID();
const viewerA = randomUUID();
const ownerB = randomUUID();
const stranger = randomUUID();
let orgA: string;
let orgB: string;

async function makeOrg(name: string, slug: string, owner: string): Promise<string> {
  return withService(db.app, async (tx) => {
    const [org] = await tx<{ id: string }[]>`
      insert into callingagex.organizations (name, slug, created_by)
      values (${name}, ${slug}, ${owner}) returning id`;
    await tx`insert into callingagex.org_members (org_id, user_id, role) values (${org!.id}, ${owner}, 'owner')`;
    await tx`insert into callingagex.org_settings (org_id) values (${org!.id})`;
    await tx`insert into callingagex.profiles (id, email) values (${owner}, ${`${slug}@example.com`})`;
    return org!.id;
  });
}

beforeAll(async () => {
  db = await startTestDatabase();
  orgA = await makeOrg('Alpha Motors', 'alpha-motors', ownerA);
  orgB = await makeOrg('Beta Clinics', 'beta-clinics', ownerB);
  await withService(db.app, async (tx) => {
    await tx`insert into callingagex.org_members (org_id, user_id, role) values (${orgA}, ${viewerA}, 'viewer')`;
    await tx`insert into callingagex.profiles (id, email) values (${viewerA}, 'viewer@example.com')`;
  });
}, 120_000);

afterAll(async () => {
  await db?.stop();
});

const as = <T>(user: string, fn: Parameters<typeof withUser<T>>[2]) => withUser(db.app, user, fn);

describe('row-level security', () => {
  it('a user only sees their own organization', async () => {
    const orgs = await as(
      ownerA,
      (tx) => tx<{ id: string }[]>`select id from callingagex.organizations`,
    );
    expect(orgs.map((o) => o.id)).toEqual([orgA]);

    const members = await as(
      ownerA,
      (tx) => tx<{ org_id: string }[]>`select org_id from callingagex.org_members`,
    );
    expect(new Set(members.map((m) => m.org_id))).toEqual(new Set([orgA]));

    const settings = await as(
      ownerB,
      (tx) => tx<{ org_id: string }[]>`select org_id from callingagex.org_settings`,
    );
    expect(settings.map((s) => s.org_id)).toEqual([orgB]);
  });

  it('a user with no membership sees nothing', async () => {
    const orgs = await as(stranger, (tx) => tx`select id from callingagex.organizations`);
    const members = await as(stranger, (tx) => tx`select 1 from callingagex.org_members`);
    expect(orgs.length + members.length).toBe(0);
  });

  it("cannot change another organization's rows", async () => {
    const updated = await as(
      ownerA,
      (tx) => tx`
      update callingagex.organizations set name = 'Hacked' where id = ${orgB} returning id`,
    );
    expect(updated.length).toBe(0);

    const removed = await as(
      ownerA,
      (tx) => tx`
      delete from callingagex.org_members where org_id = ${orgB} returning user_id`,
    );
    expect(removed.length).toBe(0);

    const [check] = await withService(
      db.app,
      (tx) => tx<{ name: string }[]>`
      select name from callingagex.organizations where id = ${orgB}`,
    );
    expect(check!.name).toBe('Beta Clinics');
  });

  it('only admins and owners can edit their own organization', async () => {
    const byViewer = await as(
      viewerA,
      (tx) => tx`
      update callingagex.organizations set industry = 'x' where id = ${orgA} returning id`,
    );
    expect(byViewer.length).toBe(0);

    const byOwner = await as(
      ownerA,
      (tx) => tx`
      update callingagex.organizations set industry = 'Automotive' where id = ${orgA} returning id`,
    );
    expect(byOwner.length).toBe(1);
  });

  it('customers cannot create organizations or read staff tables directly', async () => {
    await expect(
      as(
        ownerA,
        (tx) => tx`insert into callingagex.organizations (name, slug, created_by)
                            values ('Sneaky', 'sneaky-org', ${ownerA})`,
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(as(ownerA, (tx) => tx`select * from callingagex.platform_staff`)).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      as(ownerA, (tx) => tx`select * from callingagex.platform_settings`),
    ).rejects.toThrow(/permission denied/);
    for (const table of ['staff_alerts', 'org_notes', 'org_staff_tags']) {
      await expect(
        as(ownerA, (tx) => tx`select * from ${tx(`callingagex.${table}`)}`),
      ).rejects.toThrow(/permission denied/);
    }
  });

  it('profiles are visible only to people who share an organization', async () => {
    const seenByA = await as(
      ownerA,
      (tx) => tx<{ id: string }[]>`select id from callingagex.profiles`,
    );
    expect(new Set(seenByA.map((p) => p.id))).toEqual(new Set([ownerA, viewerA]));
  });

  it('audit log entries can only be written as yourself, and read by org admins', async () => {
    await as(
      viewerA,
      (tx) => tx`
      insert into callingagex.audit_logs (actor_type, actor_user_id, org_id, action)
      values ('customer', ${viewerA}, ${orgA}, 'test.viewer_action')`,
    );

    await expect(
      as(
        viewerA,
        (tx) => tx`
        insert into callingagex.audit_logs (actor_type, actor_user_id, org_id, action)
        values ('customer', ${ownerB}, ${orgA}, 'test.impersonation')`,
      ),
    ).rejects.toThrow(/row-level security/);

    await expect(
      as(
        ownerA,
        (tx) => tx`
        insert into callingagex.audit_logs (actor_type, actor_user_id, org_id, action)
        values ('staff', ${ownerA}, ${orgA}, 'test.fake_staff')`,
      ),
    ).rejects.toThrow(/row-level security/);

    const readByViewer = await as(viewerA, (tx) => tx`select 1 from callingagex.audit_logs`);
    expect(readByViewer.length).toBe(0);
    const readByOwner = await as(ownerA, (tx) => tx`select action from callingagex.audit_logs`);
    expect(readByOwner.length).toBe(1);
    const readByOtherOrg = await as(ownerB, (tx) => tx`select 1 from callingagex.audit_logs`);
    expect(readByOtherOrg.length).toBe(0);
  });

  it('the audit log is append-only, even for the app role', async () => {
    await expect(
      withService(db.app, (tx) => tx`update callingagex.audit_logs set action = 'x'`),
    ).rejects.toThrow(/append-only/);
    await expect(
      withService(db.app, (tx) => tx`delete from callingagex.audit_logs`),
    ).rejects.toThrow(/append-only/);
  });

  it('an organization always keeps one owner', async () => {
    await expect(
      as(
        ownerA,
        (tx) =>
          tx`delete from callingagex.org_members where org_id = ${orgA} and user_id = ${ownerA}`,
      ),
    ).rejects.toThrow(/at least one owner/);
    await expect(
      as(
        ownerA,
        (tx) => tx`update callingagex.org_members set role = 'admin'
                            where org_id = ${orgA} and user_id = ${ownerA}`,
      ),
    ).rejects.toThrow(/at least one owner/);
  });

  it('a member can leave an organization', async () => {
    const left = await as(
      viewerA,
      (tx) => tx`
      delete from callingagex.org_members where org_id = ${orgA} and user_id = ${viewerA} returning user_id`,
    );
    expect(left.length).toBe(1);
  });
});
