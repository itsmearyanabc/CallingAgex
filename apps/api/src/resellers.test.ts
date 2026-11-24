import { withService } from '@agex/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness, type TestUser } from './test/harness';

const I = '/api/internal';
const aal2 = { aal: 'aal2' as const };

let h: Harness;
let partner: TestUser;
let partnerManager: TestUser;
let clientOwner: TestUser;
let clientMember: TestUser;
let outsider: TestUser;
let staff: TestUser;
let resellerId: string;
let clientId: string;
let inviteToken: string;

const token = (url: string) => url.split('/').pop()!;

beforeAll(async () => {
  h = await startHarness();
  partner = h.authAdmin.add('owner@voicedesk.test');
  partnerManager = h.authAdmin.add('manager@voicedesk.test');
  clientOwner = h.authAdmin.add('owner@shahrealty.test');
  clientMember = h.authAdmin.add('sales@shahrealty.test');
  outsider = h.authAdmin.add('someone@else.test');
  staff = h.authAdmin.add('admin@armedias.test');
  resellerId = (await h.call('POST', `${I}/orgs`, partner, { name: 'VoiceDesk', state_code: '27' }))
    .body.organization.id;
  const inv = await h.call('POST', `${I}/orgs/${resellerId}/invitations`, partner, {
    email: partnerManager.email,
    role: 'manager',
  });
  await h.call('POST', `${I}/invitations/accept`, partnerManager, {
    token: token(inv.body.invite_url),
  });
  await h.call('POST', `${I}/orgs`, outsider, { name: 'Else' });
  await withService(h.db.app, async (tx) => {
    await tx`insert into callingagex.platform_staff (user_id, role) values (${staff.id}, 'admin')`;
    await tx`insert into callingagex.profiles (id, email) values (${staff.id}, ${staff.email}) on conflict do nothing`;
    await tx`insert into callingagex.plans (code, name, minutes, rate_paise, visibility) values
             ('wholesale', 'Wholesale 10k', 10000, 350, 'reseller'), ('starter', 'Starter', 1000, 500, 'public')`;
  });
}, 120_000);

afterAll(async () => {
  await h?.close();
});

describe('becoming a reseller', () => {
  it('only staff can turn an organization into a reseller; then wholesale plans appear', async () => {
    expect((await h.call('GET', `${I}/orgs/${resellerId}/reseller`, partner)).status).toBe(403);
    const before = await h.call('GET', `${I}/orgs/${resellerId}/plans`, partner);
    expect(before.body.plans.map((p: { code: string }) => p.code)).toEqual(['starter']);
    const res = await h.call(
      'PUT',
      `${I}/admin/orgs/${resellerId}/reseller`,
      staff,
      { reseller: true, reason: 'Signed partner agreement' },
      aal2,
    );
    expect(res.body).toEqual({ type: 'reseller' });
    const after = await h.call('GET', `${I}/orgs/${resellerId}/plans`, partner);
    expect(after.body.plans.map((p: { code: string }) => p.code).sort()).toEqual([
      'starter',
      'wholesale',
    ]);
    // Wholesale minutes (staff grant stands in for a confirmed wholesale purchase here).
    await withService(
      h.db.app,
      (tx) => tx`select callingagex.credit_minutes(${resellerId}, 'grant', 5000, 350, null,
      'wholesale-1', 'grant_credit', 'staff', ${staff.id}, 'test')`,
    );
  });

  it('branding is saved by reseller admins only, and validated', async () => {
    const brand = {
      brand_name: 'VoiceDesk',
      primary_color: '#0f766e',
      support_email: 'help@voicedesk.test',
      logo_url: 'https://cdn.voicedesk.test/logo.png',
    };
    expect(
      (await h.call('PUT', `${I}/orgs/${resellerId}/reseller/branding`, partnerManager, brand))
        .status,
    ).toBe(403);
    expect(
      (await h.call('PUT', `${I}/orgs/${resellerId}/reseller/branding`, partner, brand)).status,
    ).toBe(200);
    expect(
      (
        await h.call('PUT', `${I}/orgs/${resellerId}/reseller/branding`, partner, {
          ...brand,
          logo_url: 'javascript:x',
        })
      ).status,
    ).toBe(400);
  });
});

describe('clients', () => {
  it('a reseller creates a client with an opening balance and an owner invitation', async () => {
    const res = await h.call('POST', `${I}/orgs/${resellerId}/reseller/clients`, partner, {
      name: 'Shah Realty',
      state_code: '27',
      owner_email: clientOwner.email,
      initial_minutes: 1000,
    });
    expect(res.status).toBe(201);
    clientId = res.body.client.id;
    inviteToken = token(res.body.invite_url);
    const home = await h.call('GET', `${I}/orgs/${resellerId}/reseller`, partnerManager);
    expect(home.body.wallet.available_minutes).toBe(4000);
    expect(home.body.clients).toEqual([
      expect.objectContaining({
        id: clientId,
        name: 'Shah Realty',
        available_minutes: 1000,
        members: 0,
        pending_invite: clientOwner.email,
      }),
    ]);
    // The reseller is not a member of the client: it can't open the client's data.
    expect((await h.call('GET', `${I}/orgs/${clientId}`, partner)).status).toBe(404);
  });

  it('the first person to accept becomes the client owner and sees only the reseller brand', async () => {
    const accept = await h.call('POST', `${I}/invitations/accept`, clientOwner, {
      token: inviteToken,
    });
    expect(accept.body.role).toBe('owner');
    const me = await h.call('GET', `${I}/me`, clientOwner);
    const org = me.body.organizations.find((o: { id: string }) => o.id === clientId);
    expect(org.brand).toMatchObject({
      name: 'VoiceDesk',
      primary_color: '#0f766e',
      support_email: 'help@voicedesk.test',
    });
    expect(me.body.legal_pending).toEqual([]);
    expect(JSON.stringify(org)).not.toMatch(/calling agex/i);
    // A teammate invited later joins with the role given, not as owner.
    const inv = await h.call('POST', `${I}/orgs/${clientId}/invitations`, clientOwner, {
      email: clientMember.email,
      role: 'member',
    });
    const joined = await h.call('POST', `${I}/invitations/accept`, clientMember, {
      token: token(inv.body.invite_url),
    });
    expect(joined.body.role).toBe('member');
  });

  it('clients cannot buy minutes from the platform directly', async () => {
    const plans = await h.call('GET', `${I}/orgs/${clientId}/plans`, clientOwner);
    expect(plans.body).toEqual({ plans: [], provided_by_reseller: true });
    const [starter] = await withService(
      h.db.app,
      (tx) => tx`select id from callingagex.plans where code = 'starter'`,
    );
    const req = await h.call('POST', `${I}/orgs/${clientId}/purchase-requests`, clientOwner, {
      plan_id: starter!.id,
    });
    expect(req.status).toBe(403);
  });

  it('minutes move both ways; balances and ledgers stay consistent', async () => {
    const give = await h.call(
      'POST',
      `${I}/orgs/${resellerId}/reseller/clients/${clientId}/transfer`,
      partner,
      {
        minutes: 500,
        direction: 'to_client',
        idempotency_key: 'topup-nov-001',
      },
    );
    expect(give.body).toEqual({ reseller_available: 3500, client_available: 1500 });
    // Retried with the same key: nothing moves twice.
    const again = await h.call(
      'POST',
      `${I}/orgs/${resellerId}/reseller/clients/${clientId}/transfer`,
      partner,
      {
        minutes: 500,
        direction: 'to_client',
        idempotency_key: 'topup-nov-001',
      },
    );
    expect(again.body).toEqual({ reseller_available: 3500, client_available: 1500 });
    const back = await h.call(
      'POST',
      `${I}/orgs/${resellerId}/reseller/clients/${clientId}/transfer`,
      partner,
      {
        minutes: 200,
        direction: 'from_client',
      },
    );
    expect(back.body).toEqual({ reseller_available: 3700, client_available: 1300 });
    const tooMuch = await h.call(
      'POST',
      `${I}/orgs/${resellerId}/reseller/clients/${clientId}/transfer`,
      partner,
      {
        minutes: 99999,
        direction: 'to_client',
      },
    );
    expect(tooMuch.status).toBeGreaterThanOrEqual(400);
    // The client sees the transfer in its own statement.
    const ledger = await h.call('GET', `${I}/orgs/${clientId}/ledger`, clientOwner);
    expect(ledger.body.items.map((e: { entry_type: string }) => e.entry_type)).toContain(
      'transfer_in',
    );
    const problems = await withService(
      h.db.app,
      (tx) => tx`select * from callingagex.check_wallet_invariants()`,
    );
    expect(problems).toEqual([]);
  });

  it('only this reseller’s admins manage its clients', async () => {
    const otherOrg = (await h.call('GET', `${I}/me`, outsider)).body.organizations[0].id;
    expect(
      (
        await h.call(
          'POST',
          `${I}/orgs/${otherOrg}/reseller/clients/${clientId}/transfer`,
          outsider,
          { minutes: 1, direction: 'from_client' },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await h.call(
          'POST',
          `${I}/orgs/${resellerId}/reseller/clients/${clientId}/transfer`,
          partnerManager,
          { minutes: 1, direction: 'to_client' },
        )
      ).status,
    ).toBe(403);
    // A client can't reach the reseller's portal.
    expect((await h.call('GET', `${I}/orgs/${clientId}/reseller`, clientOwner)).status).toBe(403);
  });

  it('a reseller can suspend a client (running campaigns pause) and restore it', async () => {
    const res = await h.call(
      'POST',
      `${I}/orgs/${resellerId}/reseller/clients/${clientId}/status`,
      partner,
      {
        status: 'suspended',
        reason: 'Invoice overdue',
      },
    );
    expect(res.body).toEqual({ status: 'suspended' });
    const me = await h.call('GET', `${I}/me`, clientOwner);
    expect(me.body.organizations.find((o: { id: string }) => o.id === clientId).status).toBe(
      'suspended',
    );
    await h.call('POST', `${I}/orgs/${resellerId}/reseller/clients/${clientId}/status`, partner, {
      status: 'active',
      reason: 'Paid in full',
    });
  });
});

describe('custom domains', () => {
  it('requested by the reseller, activated by staff, then used for sign-in branding and invite links', async () => {
    const req = await h.call('PUT', `${I}/orgs/${resellerId}/reseller/domain`, partner, {
      custom_domain: 'App.VoiceDesk.test',
    });
    expect(req.body).toMatchObject({
      custom_domain: 'app.voicedesk.test',
      domain_status: 'pending',
    });
    expect(
      (
        await h.call('PUT', `${I}/orgs/${resellerId}/reseller/domain`, partner, {
          custom_domain: 'evil.armedias.com',
        })
      ).status,
    ).toBe(400);
    // Not active yet: no public branding.
    let pub = await h.call('GET', `${I}/public/branding?host=app.voicedesk.test`, null);
    expect(pub.body).toEqual({ branding: null });

    await h.call(
      'PATCH',
      `${I}/admin/resellers/${resellerId}/domain`,
      staff,
      { status: 'active' },
      aal2,
    );
    pub = await h.call('GET', `${I}/public/branding?host=app.voicedesk.test:443`, null);
    expect(pub.body.branding).toMatchObject({
      brand_name: 'VoiceDesk',
      custom_domain: 'app.voicedesk.test',
    });
    expect(JSON.stringify(pub.body)).not.toMatch(/domain_status/);

    const inv = await h.call(
      'POST',
      `${I}/orgs/${resellerId}/reseller/clients/${clientId}/invitations`,
      partner,
      {
        email: 'new@shahrealty.test',
      },
    );
    expect(inv.body.invite_url).toMatch(/^https:\/\/app\.voicedesk\.test\/invite\//);

    const list = await h.call('GET', `${I}/admin/resellers`, staff, undefined, aal2);
    expect(list.body.resellers[0]).toMatchObject({
      name: 'VoiceDesk',
      clients: 1,
      domain_status: 'active',
    });
  });

  it('staff cannot turn a reseller with clients back into a direct customer', async () => {
    const res = await h.call(
      'PUT',
      `${I}/admin/orgs/${resellerId}/reseller`,
      staff,
      { reseller: false, reason: 'Testing' },
      aal2,
    );
    expect(res.status).toBe(409);
  });
});
