import { randomUUID } from 'node:crypto';
import { notify, withService } from '@agex/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness, type TestUser } from './test/harness';

const I = '/api/internal';
const aal2 = { aal: 'aal2' as const };

let h: Harness;
let owner: TestUser;
let viewer: TestUser;
let stranger: TestUser;
let support: TestUser;
let orgId: string;
let agentId: string;

async function join(email: string, role: string): Promise<TestUser> {
  const user = h.authAdmin.add(email);
  const invite = await h.call('POST', `${I}/orgs/${orgId}/invitations`, owner, { email, role });
  await h.call('POST', `${I}/invitations/accept`, user, {
    token: invite.body.invite_url.split('/').pop(),
  });
  return user;
}

beforeAll(async () => {
  h = await startHarness();
  owner = h.authAdmin.add('owner@dash.test');
  stranger = h.authAdmin.add('stranger@else.test');
  support = h.authAdmin.add('support@armedias.test');
  orgId = (await h.call('POST', `${I}/orgs`, owner, { name: 'Dash Co' })).body.organization.id;
  await h.call('POST', `${I}/orgs`, stranger, { name: 'Else' });
  viewer = await join('viewer@dash.test', 'viewer');
  await withService(h.db.app, async (tx) => {
    await tx`insert into callingagex.platform_staff (user_id, role) values (${support.id}, 'support')`;
    await tx`insert into callingagex.profiles (id, email) values (${support.id}, ${support.email})`;
    const [a] = await tx<{ id: string }[]>`
      insert into callingagex.agents (org_id, display_name, created_by) values (${orgId}, 'Priya', ${owner.id}) returning id`;
    agentId = a!.id;
    const [v] = await tx<{ id: string }[]>`
      insert into callingagex.agent_versions (agent_id, org_id, version_no, config, status, created_by)
      values (${agentId}, ${orgId}, 1, '{}'::jsonb, 'live', ${owner.id}) returning id`;
    await tx`update callingagex.agents set live_version_id = ${v!.id} where id = ${agentId}`;
    await tx`select callingagex.refresh_agent_status(${agentId})`;
    const [pa] = await tx<{ id: string }[]>`
      insert into callingagex.provider_agents (provider_account_id, external_agent_id, org_id, agent_id, state, verified_at, linked_at)
      select id, 'ext-dash', ${orgId}, ${agentId}, 'live', now(), now() from callingagex.provider_accounts where provider_code = 'humanawaaz'
      returning id`;
    for (const [status, duration, billed] of [
      ['answered', 90, 2],
      ['no_answer', 0, 0],
      ['busy', 0, 0],
    ] as const) {
      await tx`
        insert into callingagex.calls (org_id, provider_account_id, provider_agent_id, agent_id, provider_call_id, origin,
          to_number, status, duration_seconds, billed_minutes, billing_state, provider_created_at)
        select ${orgId}, provider_account_id, id, ${agentId}, ${randomUUID()}, 'orphan', '+919800000000',
               ${status}, ${duration}, ${billed}, 'review', now()
        from callingagex.provider_agents where id = ${pa!.id}`;
    }
  });
}, 120_000);

afterAll(async () => {
  await h?.close();
});

describe('dashboard', () => {
  it('shows today’s calls from the rollup; viewers do not see call details', async () => {
    const res = await h.call('GET', `${I}/orgs/${orgId}/dashboard`, owner);
    expect(res.status).toBe(200);
    expect(res.body.today).toMatchObject({ attempted: 3, answered: 1, minutes: 2 });
    expect(res.body.last_7_days.answer_rate).toBeCloseTo(1 / 3);
    expect(res.body.series).toHaveLength(14);
    expect(res.body.series.at(-1)).toMatchObject({ answered: 1, no_answer: 1, busy: 1, failed: 0 });
    expect(res.body.recent_calls).toHaveLength(3);
    expect(res.body.wallet).toMatchObject({ available_minutes: 0 });

    const asViewer = await h.call('GET', `${I}/orgs/${orgId}/dashboard`, viewer);
    expect(asViewer.body.today.attempted).toBe(3);
    expect(asViewer.body.recent_calls).toEqual([]);
    expect((await h.call('GET', `${I}/orgs/${orgId}/dashboard`, stranger)).status).toBe(404);
  });

  it('the getting-started checklist reflects real progress', async () => {
    const res = await h.call('GET', `${I}/orgs/${orgId}/onboarding`, owner);
    expect(res.body.steps).toMatchObject({
      agent_created: true,
      agent_live: true,
      minutes: false,
      contacts: false,
      campaign: false,
    });
  });
});

describe('analytics', () => {
  it('returns totals, the previous period, a heatmap and breakdowns', async () => {
    const res = await h.call('GET', `${I}/orgs/${orgId}/analytics`, owner);
    expect(res.status).toBe(200);
    expect(res.body.range.days).toBe(30);
    expect(res.body.current).toMatchObject({ attempted: 3, answered: 1, avg_talk_seconds: 90 });
    expect(res.body.previous.attempted).toBe(0);
    expect(res.body.series).toHaveLength(30);
    expect(
      res.body.heatmap.reduce((n: number, c: { attempted: number }) => n + c.attempted, 0),
    ).toBe(3);
    expect(res.body.by_agent[0]).toMatchObject({ id: agentId, name: 'Priya', attempted: 3 });
    expect(res.body.by_campaign[0]).toMatchObject({ id: null, name: 'Not in a campaign' });
  });

  it('filters by agent and rejects bad ranges', async () => {
    const other = await h.call(
      'GET',
      `${I}/orgs/${orgId}/analytics?agent_id=${randomUUID()}`,
      owner,
    );
    expect(other.body.current.attempted).toBe(0);
    expect(
      (await h.call('GET', `${I}/orgs/${orgId}/analytics?from=2026-01-10&to=2026-01-01`, owner))
        .status,
    ).toBe(400);
    expect((await h.call('GET', `${I}/orgs/${orgId}/analytics`, stranger)).status).toBe(404);
  });
});

describe('notifications', () => {
  it('respect the minimum role and track reads per person', async () => {
    await notify(h.db.app, {
      orgId,
      minRole: 'manager',
      type: 'billing.minutes_added',
      title: '1,000 minutes added',
    });
    await notify(h.db.app, { orgId, type: 'campaign.completed', title: 'Campaign finished' });

    const ownerView = await h.call('GET', `${I}/notifications?org_id=${orgId}`, owner);
    // The owner also has the "member joined" notice from the viewer accepting the invite (admins+ only).
    expect(ownerView.body.unread).toBe(3);
    const viewerView = await h.call('GET', `${I}/notifications?org_id=${orgId}`, viewer);
    expect(viewerView.body.items.map((n: { title: string }) => n.title)).toEqual([
      'Campaign finished',
    ]);
    expect(
      (await h.call('GET', `${I}/notifications?org_id=${orgId}`, stranger)).body.items,
    ).toEqual([]);

    const ids = ownerView.body.items.map((n: { id: string }) => n.id);
    expect((await h.call('POST', `${I}/notifications/read`, owner, { ids })).status).toBe(200);
    expect((await h.call('GET', `${I}/notifications`, owner)).body.unread).toBe(0);
    // Reading is personal: the viewer still has theirs unread.
    expect((await h.call('GET', `${I}/notifications`, viewer)).body.unread).toBe(1);
  });
});

describe('support requests', () => {
  it('customers send requests; staff work them; internal notes stay internal', async () => {
    const sent = await h.call('POST', `${I}/support-requests`, viewer, {
      org_id: orgId,
      subject: 'Campaign paused',
      message: 'Why did my campaign pause?',
      page_url: '/app/campaigns',
    });
    expect(sent.status).toBe(201);
    const id = sent.body.request.id;
    expect(
      (
        await h.call('POST', `${I}/support-requests`, stranger, {
          org_id: orgId,
          subject: 'Sneaky',
          message: 'Not my organization',
        })
      ).status,
    ).toBeGreaterThanOrEqual(400);

    const inbox = await h.call('GET', `${I}/admin/support`, support, undefined, aal2);
    expect(inbox.body.requests.map((r: { id: string }) => r.id)).toContain(id);
    const patched = await h.call(
      'PATCH',
      `${I}/admin/support/${id}`,
      support,
      { status: 'waiting', staff_notes: 'Out of minutes', assign_to_me: true },
      aal2,
    );
    expect(patched.body.request).toMatchObject({ status: 'waiting' });
    // Non-staff get a 404: the admin API does not reveal itself.
    expect((await h.call('GET', `${I}/admin/support`, owner, undefined, aal2)).status).toBe(404);

    const mine = await h.call('GET', `${I}/support-requests`, viewer);
    expect(mine.body.requests).toEqual([expect.objectContaining({ id, status: 'waiting' })]);
    expect(JSON.stringify(mine.body)).not.toContain('Out of minutes');
    expect((await h.call('GET', `${I}/support-requests`, owner)).body.requests).toEqual([]);
  });
});
