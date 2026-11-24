import { withService } from '@agex/db';
import { JOBS } from '@agex/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness, type TestUser } from './test/harness';

const I = '/api/internal';
const aal2 = { aal: 'aal2' as const };

let h: Harness;
let owner: TestUser;
let viewer: TestUser;
let stranger: TestUser;
let support: TestUser;
let admin: TestUser;
let orgId: string;
let agentId: string;
let taskId: string;

const basics = {
  display_name: 'Priya',
  use_case: 'lead_qualification',
  language: 'hinglish',
  voice_gender: 'female',
} as const;

const complete = {
  ...basics,
  company_name: 'ABC Motors',
  greeting: 'Namaste! Kya main aapse car enquiry ke baare mein baat kar sakti hoon?',
  ai_disclosure: 'This is an automated AI assistant calling on behalf of ABC Motors.',
  instructions: 'Ask about budget and preferred model, then offer a showroom visit. Be polite.',
  goals: ['Book a showroom visit'],
  opt_out_line: 'Bilkul, hum aapko dobara call nahi karenge.',
};

/** Simulates the worker's verification job finding the voice agent live in the studio. */
async function workerVerifies(state = 'live') {
  await withService(
    h.db.app,
    (tx) => tx`
    update callingagex.provider_agents
       set verified_at = now(), last_synced_at = now(), state = ${state}, phone_number = '+918000000001',
           name = 'Studio Priya'
     where agent_id = ${agentId}`,
  );
}

beforeAll(async () => {
  h = await startHarness();
  owner = h.authAdmin.add('owner@abc.test');
  viewer = h.authAdmin.add('viewer@abc.test');
  stranger = h.authAdmin.add('stranger@else.test');
  support = h.authAdmin.add('support@armedias.test');
  admin = h.authAdmin.add('admin@armedias.test');
  await withService(h.db.app, async (tx) => {
    await tx`insert into callingagex.platform_staff (user_id, role) values (${support.id}, 'support'), (${admin.id}, 'admin')`;
    await tx`insert into callingagex.profiles (id, email) values (${support.id}, ${support.email}), (${admin.id}, ${admin.email})`;
  });
  orgId = (await h.call('POST', `${I}/orgs`, owner, { name: 'ABC Motors' })).body.organization.id;
  await h.call('POST', `${I}/orgs`, stranger, { name: 'Elsewhere' });
  const invite = await h.call('POST', `${I}/orgs/${orgId}/invitations`, owner, {
    email: viewer.email,
    role: 'viewer',
  });
  await h.call('POST', `${I}/invitations/accept`, viewer, {
    token: invite.body.invite_url.split('/').pop(),
  });
  // Calls allowed all day for these tests.
  await h.call('PATCH', `${I}/orgs/${orgId}/settings`, owner, {
    calling_window_start: '00:00',
    calling_window_end: '23:59',
  });
}, 120_000);

afterAll(async () => {
  await h?.close();
});

describe('Agent Builder (customer)', () => {
  it('offers templates', async () => {
    const res = await h.call('GET', `${I}/orgs/${orgId}/agent-templates`, viewer);
    expect(res.body.templates.length).toBeGreaterThanOrEqual(4);
  });

  it('managers create a draft; viewers cannot', async () => {
    expect(
      (await h.call('POST', `${I}/orgs/${orgId}/agents`, viewer, { config: basics })).status,
    ).toBe(403);
    const res = await h.call('POST', `${I}/orgs/${orgId}/agents`, owner, { config: basics });
    expect(res.status).toBe(201);
    agentId = res.body.agent.id;
  });

  it('the plan limit applies (default 1 agent before any purchase)', async () => {
    const res = await h.call('POST', `${I}/orgs/${orgId}/agents`, owner, {
      config: { ...basics, display_name: 'Second' },
    });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/allows 1 agent/);
  });

  it('other organizations cannot see or edit the agent', async () => {
    expect((await h.call('GET', `${I}/orgs/${orgId}/agents/${agentId}`, stranger)).status).toBe(
      404,
    );
    expect(
      (
        await h.call('PATCH', `${I}/orgs/${orgId}/agents/${agentId}/draft`, stranger, {
          config: basics,
        })
      ).status,
    ).toBe(404);
  });

  it('submitting needs the required fields', async () => {
    const res = await h.call('POST', `${I}/orgs/${orgId}/agents/${agentId}/submit`, owner);
    expect(res.status).toBe(400);
    expect(res.body.error.details.map((d: { path: string }) => d.path)).toEqual(
      expect.arrayContaining(['ai_disclosure', 'opt_out_line', 'goals']),
    );
  });

  it('a complete draft is submitted to the setup queue', async () => {
    await h.call('PATCH', `${I}/orgs/${orgId}/agents/${agentId}/draft`, owner, {
      config: complete,
    });
    const res = await h.call('POST', `${I}/orgs/${orgId}/agents/${agentId}/submit`, owner);
    expect(res.body.status).toBe('submitted');
    const detail = await h.call('GET', `${I}/orgs/${orgId}/agents/${agentId}`, viewer);
    expect(detail.body.agent).toMatchObject({ status: 'submitted', display_name: 'Priya' });
    expect(detail.body.versions[0]).toMatchObject({ version_no: 1, status: 'submitted' });
  });

  it('can be withdrawn before setup starts, then resubmitted', async () => {
    expect(
      (await h.call('POST', `${I}/orgs/${orgId}/agents/${agentId}/withdraw`, owner)).body.status,
    ).toBe('draft');
    expect(
      (await h.call('POST', `${I}/orgs/${orgId}/agents/${agentId}/submit`, owner)).body.status,
    ).toBe('submitted');
  });
});

describe('setup queue (staff)', () => {
  it('lists the task and shows the full configuration', async () => {
    const queue = await h.call('GET', `${I}/admin/agent-setup`, support, undefined, aal2);
    const task = queue.body.tasks.find((t: { agent_id: string }) => t.agent_id === agentId);
    expect(task).toMatchObject({ kind: 'new_agent', status: 'open', org_name: 'ABC Motors' });
    taskId = task.id;
    const detail = await h.call(
      'GET',
      `${I}/admin/agent-setup/${taskId}`,
      support,
      undefined,
      aal2,
    );
    expect(detail.body.version.config.greeting).toBe(complete.greeting);
    expect(detail.body.checklist_items).toHaveLength(6);
  });

  it('claiming moves the agent to "in setup"; it can no longer be withdrawn', async () => {
    await h.call('POST', `${I}/admin/agent-setup/${taskId}/claim`, support, undefined, aal2);
    expect(
      (await h.call('GET', `${I}/orgs/${orgId}/agents/${agentId}`, owner)).body.agent.status,
    ).toBe('in_setup');
    expect(
      (await h.call('POST', `${I}/orgs/${orgId}/agents/${agentId}/withdraw`, owner)).status,
    ).toBe(409);
  });

  it('staff can ask the customer for changes, who edits and resubmits', async () => {
    await h.call(
      'POST',
      `${I}/admin/agent-setup/${taskId}/request-changes`,
      support,
      { note: 'Please add your showroom address to the FAQs.' },
      aal2,
    );
    const detail = await h.call('GET', `${I}/orgs/${orgId}/agents/${agentId}`, owner);
    expect(detail.body.agent).toMatchObject({
      status: 'changes_requested',
      pending_note: 'Please add your showroom address to the FAQs.',
    });

    await h.call('PATCH', `${I}/orgs/${orgId}/agents/${agentId}/draft`, owner, {
      config: { ...complete, faqs: [{ q: 'Where is the showroom?', a: 'MG Road, Pune.' }] },
    });
    expect(
      (await h.call('POST', `${I}/orgs/${orgId}/agents/${agentId}/submit`, owner)).body.status,
    ).toBe('submitted');
    const queue = await h.call('GET', `${I}/admin/agent-setup`, support, undefined, aal2);
    const open = queue.body.tasks.filter((t: { agent_id: string }) => t.agent_id === agentId);
    expect(open).toHaveLength(1);
    taskId = open[0].id;
    await h.call('POST', `${I}/admin/agent-setup/${taskId}/claim`, support, undefined, aal2);
  });

  it('only admins link a voice agent; the worker is asked to verify it', async () => {
    expect(
      (
        await h.call(
          'POST',
          `${I}/admin/agent-setup/${taskId}/link`,
          support,
          { external_agent_id: 'ext-priya' },
          aal2,
        )
      ).status,
    ).toBe(403);
    const res = await h.call(
      'POST',
      `${I}/admin/agent-setup/${taskId}/link`,
      admin,
      { external_agent_id: 'ext-priya' },
      aal2,
    );
    expect(res.body.link.verification).toBe('pending');
    expect(h.jobs.sent.at(-1)).toMatchObject({ name: JOBS.agentsVerifyLink });
  });

  it('cannot go live without the checklist and a verified, live voice agent', async () => {
    const early = await h.call(
      'POST',
      `${I}/admin/agent-setup/${taskId}/complete`,
      admin,
      undefined,
      aal2,
    );
    expect(early.status).toBe(400);
    const all = Object.fromEntries(
      [
        'studio_created',
        'language_voice_match',
        'disclosure_included',
        'opt_out_included',
        'script_reviewed',
        'staff_test_call_ok',
      ].map((k) => [k, true]),
    );
    await h.call('PATCH', `${I}/admin/agent-setup/${taskId}`, support, { checklist: all }, aal2);
    expect(
      (await h.call('POST', `${I}/admin/agent-setup/${taskId}/complete`, admin, undefined, aal2))
        .status,
    ).toBe(409);
    await workerVerifies('draft');
    const notPublished = await h.call(
      'POST',
      `${I}/admin/agent-setup/${taskId}/complete`,
      admin,
      undefined,
      aal2,
    );
    expect(notPublished.body.error.message).toMatch(/not live in the studio/);
    await workerVerifies('live');
    const done = await h.call(
      'POST',
      `${I}/admin/agent-setup/${taskId}/complete`,
      admin,
      undefined,
      aal2,
    );
    expect(done.body.status).toBe('live');
  });

  it('a voice agent cannot be linked to a second Calling Agex agent', async () => {
    const other = await h.call('POST', `${I}/orgs`, viewer, { name: 'Viewer Org' });
    const otherOrg = other.body.organization.id;
    const created = await h.call('POST', `${I}/orgs/${otherOrg}/agents`, viewer, {
      config: { ...complete, display_name: 'Copycat' },
    });
    await h.call('POST', `${I}/orgs/${otherOrg}/agents/${created.body.agent.id}/submit`, viewer);
    const queue = await h.call('GET', `${I}/admin/agent-setup`, admin, undefined, aal2);
    const task = queue.body.tasks.find(
      (t: { agent_id: string }) => t.agent_id === created.body.agent.id,
    );
    const res = await h.call(
      'POST',
      `${I}/admin/agent-setup/${task.id}/link`,
      admin,
      { external_agent_id: 'ext-priya' },
      aal2,
    );
    expect(res.status).toBe(409);
  });
});

describe('live agent (customer)', () => {
  it('customers see the caller number and status, never the voice agent id', async () => {
    const detail = await h.call('GET', `${I}/orgs/${orgId}/agents/${agentId}`, viewer);
    expect(detail.body.agent).toMatchObject({
      status: 'live',
      voice_state: 'live',
      phone_number: '+918000000001',
    });
    expect(JSON.stringify(detail.body)).not.toContain('ext-priya');
    expect(JSON.stringify(detail.body)).not.toContain('Studio Priya');
    const list = await h.call('GET', `${I}/orgs/${orgId}/agents`, viewer);
    expect(JSON.stringify(list.body)).not.toContain('ext-priya');
  });

  it('test calls need minutes, a valid Indian number and the right role', async () => {
    const url = `${I}/orgs/${orgId}/agents/${agentId}/test-calls`;
    expect((await h.call('POST', url, viewer, { to_number: '9876543210' })).status).toBe(403);
    expect((await h.call('POST', url, owner, { to_number: '+14155552671' })).status).toBe(400);
    const broke = await h.call('POST', url, owner, { to_number: '9876543210' });
    expect(broke.status).toBe(402);

    await withService(
      h.db.app,
      (tx) =>
        tx`select callingagex.credit_minutes(${orgId}, 'grant', 20, 0, null, 'test-grant', 'grant_credit', 'system', null, 'test')`,
    );
    const ok = await h.call('POST', url, owner, {
      to_number: '98765 43210',
      recipient_name: 'Aryan',
    });
    expect(ok.status).toBe(201);
    expect(ok.body.test_call).toMatchObject({ to_number: '+919876543210', status: 'requested' });
    expect(h.jobs.sent.at(-1)).toEqual({
      name: JOBS.testCallSend,
      data: { testCallId: ok.body.test_call.id },
    });
    const wallet = await h.call('GET', `${I}/orgs/${orgId}/wallet`, owner);
    expect(wallet.body.wallet).toMatchObject({ available_minutes: 15, held_minutes: 5 });

    // One at a time per agent.
    expect((await h.call('POST', url, owner, { to_number: '9876543211' })).status).toBe(409);
  });

  it('customers can pause and resume a live agent', async () => {
    await withService(
      h.db.app,
      (tx) =>
        tx`update callingagex.test_calls set status = 'completed' where agent_id = ${agentId}`,
    );
    expect(
      (await h.call('POST', `${I}/orgs/${orgId}/agents/${agentId}/pause`, owner)).body.status,
    ).toBe('paused');
    expect(
      (
        await h.call('POST', `${I}/orgs/${orgId}/agents/${agentId}/test-calls`, owner, {
          to_number: '9876543210',
        })
      ).status,
    ).toBe(409);
    expect(
      (await h.call('POST', `${I}/orgs/${orgId}/agents/${agentId}/resume`, owner)).body.status,
    ).toBe('live');
  });

  it('editing a live agent creates an update; the live version keeps working meanwhile', async () => {
    await h.call('PATCH', `${I}/orgs/${orgId}/agents/${agentId}/draft`, owner, {
      config: { ...complete, greeting: 'Hello! Updated greeting here.' },
    });
    expect(
      (await h.call('POST', `${I}/orgs/${orgId}/agents/${agentId}/submit`, owner)).body.status,
    ).toBe('update_pending');
    const queue = await h.call('GET', `${I}/admin/agent-setup`, admin, undefined, aal2);
    const task = queue.body.tasks.find(
      (t: { agent_id: string; kind: string }) => t.agent_id === agentId,
    );
    expect(task.kind).toBe('update');
    const detail = await h.call('GET', `${I}/admin/agent-setup/${task.id}`, admin, undefined, aal2);
    expect(detail.body.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'greeting', after: 'Hello! Updated greeting here.' }),
      ]),
    );
  });
});
