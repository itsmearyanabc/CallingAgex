import { withService } from '@agex/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness, type TestUser } from './test/harness';

let h: Harness;
let alice: TestUser; // owner of Alpha
let bob: TestUser; // invited to Alpha
let carol: TestUser; // unrelated user with her own org
let orgA: string;
let orgC: string;

const I = '/api/internal';

beforeAll(async () => {
  h = await startHarness();
  alice = h.authAdmin.add('alice@alpha.test');
  bob = h.authAdmin.add('bob@alpha.test');
  carol = h.authAdmin.add('carol@gamma.test');
}, 120_000);

afterAll(async () => {
  await h?.close();
});

describe('authentication', () => {
  it('rejects missing, malformed and expired tokens', async () => {
    expect((await h.call('GET', `${I}/me`)).status).toBe(401);
    const bad = await h.app.inject({
      method: 'GET',
      url: `${I}/me`,
      headers: { authorization: 'Bearer not-a-jwt' },
    });
    expect(bad.statusCode).toBe(401);
    const expired = await h.token(alice, { expiresIn: '-1m' });
    const res = await h.app.inject({
      method: 'GET',
      url: `${I}/me`,
      headers: { authorization: `Bearer ${expired}` },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('unauthenticated');
  });

  it('GET /me creates the profile on first call', async () => {
    const res = await h.call('GET', `${I}/me`, alice);
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe('alice@alpha.test');
    expect(res.body.organizations).toEqual([]);
    expect(res.body.staff).toBeNull();
    expect(res.body.aal).toBe('aal1');
  });
});

describe('organizations', () => {
  it('onboarding creates an org with the creator as owner', async () => {
    const res = await h.call('POST', `${I}/orgs`, alice, {
      name: 'Alpha Motors',
      industry: 'Automotive',
      state_code: '27',
      gstin: '27aapfu0939f1zv',
    });
    expect(res.status).toBe(201);
    expect(res.body.organization).toMatchObject({
      name: 'Alpha Motors',
      role: 'owner',
      gstin: '27AAPFU0939F1ZV',
      status: 'active',
    });
    expect(res.body.organization.slug).toMatch(/^alpha-motors-[0-9a-f]{6}$/);
    orgA = res.body.organization.id;

    const carolOrg = await h.call('POST', `${I}/orgs`, carol, { name: 'Gamma Clinics' });
    orgC = carolOrg.body.organization.id;

    const me = await h.call('GET', `${I}/me`, alice);
    expect(me.body.organizations).toEqual([
      expect.objectContaining({ id: orgA, role: 'owner', name: 'Alpha Motors' }),
    ]);
  });

  it('validates input with a readable message', async () => {
    const res = await h.call('POST', `${I}/orgs`, alice, { name: 'A', gstin: 'nope' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_failed');
    expect(res.body.error.details.map((d: { path: string }) => d.path)).toEqual(
      expect.arrayContaining(['name', 'gstin']),
    );
  });

  it('enforces the per-user organization limit', async () => {
    await withService(
      h.db.app,
      (tx) => tx`update callingagex.platform_settings set max_orgs_per_user = 1`,
    );
    const res = await h.call('POST', `${I}/orgs`, alice, { name: 'Second Org' });
    expect(res.status).toBe(409);
    await withService(
      h.db.app,
      (tx) => tx`update callingagex.platform_settings set max_orgs_per_user = 3`,
    );
  });

  it('other users cannot see or edit the organization (404, not 403)', async () => {
    expect((await h.call('GET', `${I}/orgs/${orgA}`, carol)).status).toBe(404);
    expect((await h.call('PATCH', `${I}/orgs/${orgA}`, carol, { name: 'Pwned' })).status).toBe(404);
    expect((await h.call('GET', `${I}/orgs/${orgA}/members`, carol)).status).toBe(404);
    expect((await h.call('GET', `${I}/orgs/not-a-uuid`, carol)).status).toBe(404);
    const org = await h.call('GET', `${I}/orgs/${orgA}`, alice);
    expect(org.body.organization.name).toBe('Alpha Motors');
  });

  it('owner edits the organization and the change is audited', async () => {
    const res = await h.call('PATCH', `${I}/orgs/${orgA}`, alice, {
      billing_name: 'Alpha Motors Pvt Ltd',
      billing_address: {
        line1: '1 MG Road',
        city: 'Pune',
        state: 'Maharashtra',
        pincode: '411001',
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.organization.billing_address.city).toBe('Pune');

    const logs = await h.call('GET', `${I}/orgs/${orgA}/audit-logs`, alice);
    const actions = logs.body.items.map((i: { action: string }) => i.action);
    expect(actions).toEqual(expect.arrayContaining(['org.created', 'org.updated']));
    const updated = logs.body.items.find((i: { action: string }) => i.action === 'org.updated');
    expect(updated.after.billing_name).toBe('Alpha Motors Pvt Ltd');
  });

  it('settings validate the calling window', async () => {
    const bad = await h.call('PATCH', `${I}/orgs/${orgA}/settings`, alice, {
      calling_window_start: '19:00',
      calling_window_end: '10:00',
    });
    expect(bad.status).toBe(400);
    const ok = await h.call('PATCH', `${I}/orgs/${orgA}/settings`, alice, {
      calling_window_start: '09:30',
      low_balance_minutes: 100,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.settings).toMatchObject({
      calling_window_start: '09:30',
      low_balance_minutes: 100,
    });
  });
});

describe('invitations and members', () => {
  let inviteToken: string;

  it('an admin invites by email and gets a shareable link', async () => {
    const res = await h.call('POST', `${I}/orgs/${orgA}/invitations`, alice, {
      email: 'Bob@Alpha.test',
      role: 'manager',
    });
    expect(res.status).toBe(201);
    expect(res.body.invite_url).toMatch(/^https:\/\/app\.test\/invite\/[A-Za-z0-9_-]{43}$/);
    inviteToken = res.body.invite_url.split('/').pop();

    const list = await h.call('GET', `${I}/orgs/${orgA}/invitations`, alice);
    expect(list.body.invitations).toHaveLength(1);
    expect(list.body.invitations[0]).toMatchObject({ email: 'bob@alpha.test', role: 'manager' });
  });

  it('the invite can be previewed without signing in', async () => {
    const res = await h.call('GET', `${I}/invitations/preview?token=${inviteToken}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      organization_name: 'Alpha Motors',
      role: 'manager',
      email_hint: 'b***@alpha.test',
      status: 'valid',
    });
  });

  it('only the invited email can accept, and only once', async () => {
    const wrong = await h.call('POST', `${I}/invitations/accept`, carol, { token: inviteToken });
    expect(wrong.status).toBe(403);

    const ok = await h.call('POST', `${I}/invitations/accept`, bob, { token: inviteToken });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ organization_id: orgA, role: 'manager' });

    const again = await h.call('POST', `${I}/invitations/accept`, bob, { token: inviteToken });
    expect(again.status).toBe(409);

    const members = await h.call('GET', `${I}/orgs/${orgA}/members`, bob);
    expect(
      members.body.members.map((m: { email: string; role: string }) => [m.email, m.role]),
    ).toEqual([
      ['alice@alpha.test', 'owner'],
      ['bob@alpha.test', 'manager'],
    ]);
  });

  it('managers cannot edit the organization or manage members', async () => {
    expect((await h.call('PATCH', `${I}/orgs/${orgA}`, bob, { name: 'Bob Motors' })).status).toBe(
      403,
    );
    expect(
      (
        await h.call('POST', `${I}/orgs/${orgA}/invitations`, bob, {
          email: 'x@y.test',
          role: 'viewer',
        })
      ).status,
    ).toBe(403);
    expect((await h.call('GET', `${I}/orgs/${orgA}/audit-logs`, bob)).status).toBe(403);
  });

  it('role changes follow the rules', async () => {
    const promote = await h.call('PATCH', `${I}/orgs/${orgA}/members/${bob.id}`, alice, {
      role: 'admin',
    });
    expect(promote.status).toBe(200);
    const toOwner = await h.call('PATCH', `${I}/orgs/${orgA}/members/${bob.id}`, alice, {
      role: 'owner',
    });
    expect(toOwner.status).toBe(403);
    const adminOnOwner = await h.call('PATCH', `${I}/orgs/${orgA}/members/${alice.id}`, bob, {
      role: 'viewer',
    });
    expect(adminOnOwner.status).toBe(403);
    const removeOwner = await h.call('DELETE', `${I}/orgs/${orgA}/members/${alice.id}`, bob);
    expect(removeOwner.status).toBe(403);
  });

  it('the last owner cannot leave; ownership can be transferred', async () => {
    const leave = await h.call('DELETE', `${I}/orgs/${orgA}/members/${alice.id}`, alice);
    expect(leave.status).toBe(409);
    expect(leave.body.error.message).toMatch(/at least one owner/);

    const transfer = await h.call('POST', `${I}/orgs/${orgA}/transfer-ownership`, alice, {
      user_id: bob.id,
    });
    expect(transfer.status).toBe(200);
    const members = await h.call('GET', `${I}/orgs/${orgA}/members`, alice);
    expect(
      Object.fromEntries(
        members.body.members.map((m: { email: string; role: string }) => [m.email, m.role]),
      ),
    ).toEqual({
      'bob@alpha.test': 'owner',
      'alice@alpha.test': 'admin',
    });
  });

  it('revoked invitations cannot be used', async () => {
    const created = await h.call('POST', `${I}/orgs/${orgA}/invitations`, bob, {
      email: 'carol@gamma.test',
      role: 'viewer',
    });
    const token = created.body.invite_url.split('/').pop();
    expect(
      (await h.call('DELETE', `${I}/orgs/${orgA}/invitations/${created.body.invitation.id}`, bob))
        .status,
    ).toBe(204);
    const accept = await h.call('POST', `${I}/invitations/accept`, carol, { token });
    expect(accept.status).toBe(409);
    expect(accept.body.error.message).toMatch(/cancelled/);
  });
});

describe('organization security settings', () => {
  it('suspended organizations are read-only', async () => {
    await withService(
      h.db.app,
      (tx) => tx`update callingagex.organizations set status = 'suspended' where id = ${orgC}`,
    );
    expect((await h.call('GET', `${I}/orgs/${orgC}`, carol)).status).toBe(200);
    const write = await h.call('PATCH', `${I}/orgs/${orgC}`, carol, { industry: 'Health' });
    expect(write.status).toBe(403);
    expect(write.body.error.code).toBe('org_suspended');
    await withService(
      h.db.app,
      (tx) => tx`update callingagex.organizations set status = 'active' where id = ${orgC}`,
    );
  });

  it('an organization can require two-factor authentication', async () => {
    expect(
      (await h.call('PATCH', `${I}/orgs/${orgC}/settings`, carol, { require_mfa: true })).status,
    ).toBe(200);
    const aal1 = await h.call('GET', `${I}/orgs/${orgC}`, carol);
    expect(aal1.status).toBe(403);
    expect(aal1.body.error.code).toBe('mfa_required');
    const aal2 = await h.call('GET', `${I}/orgs/${orgC}`, carol, undefined, { aal: 'aal2' });
    expect(aal2.status).toBe(200);
  });
});

describe('admin panel API', () => {
  let root: TestUser;
  let support: TestUser;

  beforeAll(async () => {
    root = h.authAdmin.add('info@armedias.test');
    support = h.authAdmin.add('support@armedias.test');
    await withService(h.db.app, async (tx) => {
      await tx`insert into callingagex.platform_staff (user_id, role) values (${root.id}, 'super_admin'), (${support.id}, 'support')`;
      await tx`insert into callingagex.profiles (id, email) values (${root.id}, ${root.email}), (${support.id}, ${support.email})`;
    });
  });

  const aal2 = { aal: 'aal2' as const };

  it('is invisible to customers (404)', async () => {
    expect((await h.call('GET', `${I}/admin/session`, alice, undefined, aal2)).status).toBe(404);
    expect((await h.call('GET', `${I}/admin/orgs`, alice, undefined, aal2)).status).toBe(404);
  });

  it('requires a second factor for everything except the session check', async () => {
    const session = await h.call('GET', `${I}/admin/session`, root);
    expect(session.status).toBe(200);
    expect(session.body.mfa).toEqual({ required: true, satisfied: false });
    const orgs = await h.call('GET', `${I}/admin/orgs`, root);
    expect(orgs.status).toBe(403);
    expect(orgs.body.error.code).toBe('mfa_required');
  });

  it('lists and searches organizations', async () => {
    const all = await h.call('GET', `${I}/admin/orgs`, root, undefined, aal2);
    expect(all.status).toBe(200);
    expect(all.body.items.map((o: { name: string }) => o.name).sort()).toEqual([
      'Alpha Motors',
      'Gamma Clinics',
    ]);
    const byEmail = await h.call('GET', `${I}/admin/orgs?q=carol@`, root, undefined, aal2);
    expect(byEmail.body.items.map((o: { name: string }) => o.name)).toEqual(['Gamma Clinics']);
    const page = await h.call('GET', `${I}/admin/orgs?limit=1`, root, undefined, aal2);
    expect(page.body.items).toHaveLength(1);
    const next = await h.call(
      'GET',
      `${I}/admin/orgs?limit=1&cursor=${page.body.next_cursor}`,
      root,
      undefined,
      aal2,
    );
    expect(next.body.items).toHaveLength(1);
    expect(next.body.items[0].id).not.toBe(page.body.items[0].id);
  });

  it('suspension needs a reason and the right role, and is audited', async () => {
    const bySupport = await h.call(
      'POST',
      `${I}/admin/orgs/${orgC}/suspend`,
      support,
      { reason: 'spam calls' },
      aal2,
    );
    expect(bySupport.status).toBe(403);
    const noReason = await h.call('POST', `${I}/admin/orgs/${orgC}/suspend`, root, {}, aal2);
    expect(noReason.status).toBe(400);
    const ok = await h.call(
      'POST',
      `${I}/admin/orgs/${orgC}/suspend`,
      root,
      { reason: 'Complaint review' },
      aal2,
    );
    expect(ok.body).toEqual({ status: 'suspended', changed: true });

    const detail = await h.call('GET', `${I}/admin/orgs/${orgC}`, support, undefined, aal2);
    expect(detail.body.organization.status).toBe('suspended');
    expect(detail.body.activity[0]).toMatchObject({
      action: 'admin.org_suspended',
      reason: 'Complaint review',
    });

    await h.call(
      'POST',
      `${I}/admin/orgs/${orgC}/unsuspend`,
      root,
      { reason: 'Review complete' },
      aal2,
    );
  });

  it('lists users with their organizations', async () => {
    const res = await h.call('GET', `${I}/admin/users`, support, undefined, aal2);
    const bobRow = res.body.items.find((u: { email: string }) => u.email === 'bob@alpha.test');
    expect(bobRow.organizations).toEqual([
      expect.objectContaining({ name: 'Alpha Motors', role: 'owner' }),
    ]);
    const rootRow = res.body.items.find((u: { email: string }) => u.email === 'info@armedias.test');
    expect(rootRow.staff_role).toBe('super_admin');
  });

  it('resets a user’s MFA with a reason', async () => {
    h.authAdmin.factors.set(carol.id, [{ id: 'f1', factor_type: 'totp', status: 'verified' }]);
    const res = await h.call(
      'POST',
      `${I}/admin/users/${carol.id}/reset-mfa`,
      support,
      { reason: 'Lost phone' },
      aal2,
    );
    expect(res.body).toEqual({ factors_removed: 1 });
    expect(await h.authAdmin.listFactors(carol.id)).toEqual([]);
  });

  it('only super admins manage staff, and the last super admin is protected', async () => {
    const bySupport = await h.call(
      'POST',
      `${I}/admin/staff`,
      support,
      { email: 'new@armedias.test', role: 'finance' },
      aal2,
    );
    expect(bySupport.status).toBe(403);

    const added = await h.call(
      'POST',
      `${I}/admin/staff`,
      root,
      { email: 'new@armedias.test', role: 'finance' },
      aal2,
    );
    expect(added.status).toBe(201);
    expect(added.body.invited).toBe(true);
    expect(h.authAdmin.invited).toContain('new@armedias.test');

    const self = await h.call(
      'PATCH',
      `${I}/admin/staff/${root.id}`,
      root,
      { is_active: false },
      aal2,
    );
    expect(self.status).toBe(403);

    const deactivated = await h.call(
      'PATCH',
      `${I}/admin/staff/${support.id}`,
      root,
      { is_active: false },
      aal2,
    );
    expect(deactivated.status).toBe(200);
    // Takes effect immediately (cache invalidated).
    expect((await h.call('GET', `${I}/admin/session`, support, undefined, aal2)).status).toBe(404);
  });

  it('platform settings: everyone on staff reads, only super admins write', async () => {
    const write = await h.call(
      'PATCH',
      `${I}/admin/platform-settings`,
      root,
      {
        company_legal_name: 'ARMEDIAS',
        company_state_code: '27',
        bank_details: { upi: 'armedias@upi' },
      },
      aal2,
    );
    expect(write.status).toBe(200);
    expect(write.body.settings).toMatchObject({
      company_legal_name: 'ARMEDIAS',
      bank_details: { upi: 'armedias@upi' },
    });
    const logs = await h.call('GET', `${I}/admin/audit-logs?action=admin.`, root, undefined, aal2);
    const actions = logs.body.items.map((i: { action: string }) => i.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'admin.platform_settings_updated',
        'admin.staff_added',
        'admin.org_suspended',
      ]),
    );
  });
});
