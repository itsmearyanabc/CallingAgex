import { randomUUID } from 'node:crypto';
import { withService } from '@agex/db';
import { COMPLIANCE_TEXT_VERSION, JOBS } from '@agex/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness, type TestUser } from './test/harness';

const I = '/api/internal';
const aal2 = { aal: 'aal2' as const };

let h: Harness;
let owner: TestUser;
let member: TestUser;
let stranger: TestUser;
let finance: TestUser;
let orgId: string;
let agentId: string;
let listId: string;
let campaignId: string;

beforeAll(async () => {
  h = await startHarness();
  owner = h.authAdmin.add('owner@calls.test');
  member = h.authAdmin.add('member@calls.test');
  stranger = h.authAdmin.add('stranger@else.test');
  finance = h.authAdmin.add('finance@armedias.test');
  orgId = (await h.call('POST', `${I}/orgs`, owner, { name: 'Calls Co' })).body.organization.id;
  await h.call('POST', `${I}/orgs`, stranger, { name: 'Else' });
  const invite = await h.call('POST', `${I}/orgs/${orgId}/invitations`, owner, {
    email: member.email,
    role: 'member',
  });
  await h.call('POST', `${I}/invitations/accept`, member, {
    token: invite.body.invite_url.split('/').pop(),
  });
  await withService(h.db.app, async (tx) => {
    await tx`insert into callingagex.platform_staff (user_id, role) values (${finance.id}, 'finance')`;
    await tx`insert into callingagex.profiles (id, email) values (${finance.id}, ${finance.email})`;
    const [a] = await tx<{ id: string }[]>`
      insert into callingagex.agents (org_id, display_name, created_by) values (${orgId}, 'Priya', ${owner.id}) returning id`;
    agentId = a!.id;
    const [v] = await tx<{ id: string }[]>`
      insert into callingagex.agent_versions (agent_id, org_id, version_no, config, status, created_by)
      values (${agentId}, ${orgId}, 1, '{}'::jsonb, 'live', ${owner.id}) returning id`;
    await tx`update callingagex.agents set live_version_id = ${v!.id} where id = ${agentId}`;
    await tx`select callingagex.refresh_agent_status(${agentId})`;
    await tx`insert into callingagex.provider_agents (provider_account_id, external_agent_id, org_id, agent_id, state, verified_at, linked_at)
             select id, 'ext-calls', ${orgId}, ${agentId}, 'live', now(), now() from callingagex.provider_accounts where provider_code = 'humanawaaz'`;
  });
}, 120_000);

afterAll(async () => {
  await h?.close();
});

describe('contacts', () => {
  it('managers add contacts (numbers normalised to +91); duplicates are rejected', async () => {
    listId = (await h.call('POST', `${I}/orgs/${orgId}/lists`, owner, { name: 'Diwali leads' }))
      .body.list.id;
    const add = await h.call('POST', `${I}/orgs/${orgId}/contacts`, owner, {
      phone: '98765 43210',
      name: 'Ravi',
      list_ids: [listId],
    });
    expect(add.status).toBe(201);
    expect(add.body.contact.phone_e164).toBe('+919876543210');
    expect(
      (await h.call('POST', `${I}/orgs/${orgId}/contacts`, owner, { phone: '+919876543210' }))
        .status,
    ).toBe(409);
    expect(
      (await h.call('POST', `${I}/orgs/${orgId}/contacts`, owner, { phone: '+14155552671' }))
        .status,
    ).toBe(400);
    expect(
      (await h.call('POST', `${I}/orgs/${orgId}/contacts`, member, { phone: '9811111111' })).status,
    ).toBe(403);
    for (const phone of ['9811111111', '9822222222', '9833333333']) {
      await h.call('POST', `${I}/orgs/${orgId}/contacts`, owner, { phone, list_ids: [listId] });
    }
    const list = await h.call('GET', `${I}/orgs/${orgId}/contacts?q=9876`, member);
    expect(list.body.items.map((c: { name: string }) => c.name)).toEqual(['Ravi']);
    expect((await h.call('GET', `${I}/orgs/${orgId}/contacts`, stranger)).status).toBe(404);
  });

  it('CSV imports are queued for the worker', async () => {
    const res = await h.call('POST', `${I}/orgs/${orgId}/imports`, owner, {
      file_name: 'leads.csv',
      csv: 'name,phone\nA,9876500001\nB,9876500002\n',
      mapping: { phone: 1, name: 0 },
      new_list_name: 'Imported',
      consent_status: 'obtained',
    });
    expect(res.status).toBe(202);
    expect(h.jobs.sent.at(-1)).toEqual({
      name: JOBS.contactsImport,
      data: { importId: res.body.import.id },
    });
    const status = await h.call('GET', `${I}/orgs/${orgId}/imports/${res.body.import.id}`, owner);
    expect(status.body.import).toMatchObject({ status: 'queued', total_rows: 2 });
    expect(JSON.stringify(status.body)).not.toContain('9876500001');
  });

  it('numbers on the do-not-call list are skipped when a campaign launches', async () => {
    const res = await h.call('POST', `${I}/orgs/${orgId}/suppression`, owner, {
      phones: ['9811111111', 'garbage'],
    });
    expect(res.body).toEqual({ added: 1, invalid: 1 });
  });
});

describe('campaigns', () => {
  it('a draft shows who will be called', async () => {
    const res = await h.call('POST', `${I}/orgs/${orgId}/campaigns`, owner, {
      name: 'Diwali follow-up',
      agent_id: agentId,
      list_ids: [listId],
      purpose: 'service',
    });
    expect(res.status).toBe(201);
    campaignId = res.body.campaign.id;
    const detail = await h.call('GET', `${I}/orgs/${orgId}/campaigns/${campaignId}`, member);
    expect(detail.body.audience).toEqual({
      total: 4,
      opted_out: 1,
      suppressed: 0,
      withdrawn: 0,
      eligible: 3,
    });
    expect(detail.body.campaign).toMatchObject({
      status: 'draft',
      window_start: '10:00',
      window_end: '19:00',
    });
  });

  it('launch requires the consent confirmation and enough minutes', async () => {
    const url = `${I}/orgs/${orgId}/campaigns/${campaignId}/launch`;
    expect((await h.call('POST', url, owner, {})).status).toBe(400);
    const broke = await h.call('POST', url, owner, {
      accept_compliance: true,
      compliance_version: COMPLIANCE_TEXT_VERSION,
    });
    expect(broke.status).toBe(402);
    expect(broke.body.error.message).toMatch(/at least 6 minutes/);

    await withService(
      h.db.app,
      (tx) =>
        tx`select callingagex.credit_minutes(${orgId}, 'grant', 100, 500, null, ${randomUUID()}, 'grant_credit', 'system', null, 't')`,
    );
    const ok = await h.call('POST', url, owner, {
      accept_compliance: true,
      compliance_version: COMPLIANCE_TEXT_VERSION,
    });
    expect(ok.body).toEqual({ status: 'running', recipients: 3 });
    const recipients = await h.call(
      'GET',
      `${I}/orgs/${orgId}/campaigns/${campaignId}/recipients`,
      member,
    );
    const skipped = recipients.body.items.filter((r: { status: string }) => r.status === 'skipped');
    expect(skipped).toEqual([
      expect.objectContaining({ phone_e164: '+919811111111', skip_reason: 'opted_out' }),
    ]);
    const [lane] = await h.db.app`select 1 from callingagex.agent_lanes where org_id = ${orgId}`;
    expect(lane).toBeDefined();
  });

  it('promotional campaigns need staff approval (DLT)', async () => {
    const res = await h.call('POST', `${I}/orgs/${orgId}/campaigns`, owner, {
      name: 'Promo blast',
      agent_id: agentId,
      list_ids: [listId],
      purpose: 'promotional',
    });
    const launch = await h.call(
      'POST',
      `${I}/orgs/${orgId}/campaigns/${res.body.campaign.id}/launch`,
      owner,
      {
        accept_compliance: true,
        compliance_version: COMPLIANCE_TEXT_VERSION,
      },
    );
    expect(launch.status).toBe(403);
    expect(launch.body.error.message).toMatch(/DLT/);
  });

  it('pause, resume and stop', async () => {
    const base = `${I}/orgs/${orgId}/campaigns/${campaignId}`;
    expect((await h.call('POST', `${base}/pause`, member)).status).toBe(403);
    expect((await h.call('POST', `${base}/pause`, owner)).body.status).toBe('paused');
    expect((await h.call('POST', `${base}/resume`, owner)).body.status).toBe('running');
    expect((await h.call('POST', `${base}/stop`, owner)).body.status).toBe('stopped');
    const recipients = await h.call('GET', `${base}/recipients?status=canceled`, owner);
    expect(recipients.body.items).toHaveLength(3);
    expect((await h.call('POST', `${base}/resume`, owner)).status).toBe(409);
  });
});

describe('calls', () => {
  let callId: string;

  beforeAll(async () => {
    await withService(h.db.app, async (tx) => {
      const [c] = await tx<{ id: string }[]>`
        insert into callingagex.calls (org_id, provider_account_id, provider_agent_id, agent_id, provider_call_id, origin,
          campaign_id, to_number, status, duration_seconds, billed_minutes, billing_state, provider_created_at,
          summary, transcript, transcript_state, billing_note)
        select ${orgId}, pa.provider_account_id, pa.id, ${agentId}, 'pc-1', 'orphan', ${campaignId}, '+919822222222',
               'answered', 130, 0, 'review', now(), 'Wants a callback', 'Agent: Hi\nCustomer: Hello', 'available', 'internal note'
        from callingagex.provider_agents pa where pa.agent_id = ${agentId}
        returning id`;
      callId = c!.id;
    });
  });

  it('members see call history; transcripts follow the organization setting', async () => {
    const list = await h.call('GET', `${I}/orgs/${orgId}/calls`, member);
    expect(list.body.items).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain('internal note');
    const detail = await h.call('GET', `${I}/orgs/${orgId}/calls/${callId}`, member);
    expect(detail.body.call.transcript).toContain('Customer: Hello');

    await h.call('PATCH', `${I}/orgs/${orgId}/settings`, owner, { transcript_min_role: 'manager' });
    const hidden = await h.call('GET', `${I}/orgs/${orgId}/calls/${callId}`, member);
    expect(hidden.body.call).toMatchObject({
      transcript: null,
      transcript_hidden: true,
      summary: 'Wants a callback',
    });
    expect((await h.call('GET', `${I}/orgs/${orgId}/calls/${callId}`, stranger)).status).toBe(404);
  });

  it('call history downloads as CSV without internal fields', async () => {
    const res = await h.call('GET', `${I}/orgs/${orgId}/calls/export?status=answered`, member);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    const text = res.text;
    expect(text).toContain('+919822222222');
    expect(text).toContain('Wants a callback');
    expect(text).not.toContain('internal note');
    expect(text).not.toContain('pc-1');
    expect((await h.call('GET', `${I}/orgs/${orgId}/calls/export`, stranger)).status).toBe(404);
  });

  it('anyone who can see a call can mark the person as "do not call"', async () => {
    await h.call('POST', `${I}/orgs/${orgId}/calls/${callId}/opt-out`, member);
    const detail = await h.call('GET', `${I}/orgs/${orgId}/calls/${callId}`, owner);
    expect(detail.body.opted_out).toBe(true);
  });

  it('staff resolve calls that need a billing decision', async () => {
    const review = await h.call(
      'GET',
      `${I}/admin/calls?billing_state=review`,
      finance,
      undefined,
      aal2,
    );
    expect(review.body.calls.map((c: { id: string }) => c.id)).toContain(callId);
    const res = await h.call(
      'POST',
      `${I}/admin/calls/${callId}/resolve`,
      finance,
      { action: 'charge', reason: 'Customer confirmed this call' },
      aal2,
    );
    expect(res.status).toBe(200);
    const wallet = await h.call('GET', `${I}/orgs/${orgId}/wallet`, owner);
    expect(wallet.body.wallet.available_minutes).toBe(97);
    expect(
      (
        await h.call(
          'POST',
          `${I}/admin/calls/${callId}/resolve`,
          finance,
          { action: 'charge', reason: 'again please' },
          aal2,
        )
      ).status,
    ).toBe(409);
  });
});
