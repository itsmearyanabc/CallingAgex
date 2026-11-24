import { withService } from '@agex/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { turnstileVerifier } from './lib/turnstile';
import { startHarness, type Harness, type TestUser } from './test/harness';

const I = '/api/internal';
const aal2 = { aal: 'aal2' as const };

let h: Harness;
let support: TestUser;
let customer: TestUser;

beforeAll(async () => {
  h = await startHarness();
  support = h.authAdmin.add('support@armedias.test');
  customer = h.authAdmin.add('someone@customer.test');
  await withService(h.db.app, async (tx) => {
    await tx`insert into callingagex.platform_staff (user_id, role) values (${support.id}, 'support')`;
    await tx`insert into callingagex.profiles (id, email) values (${support.id}, ${support.email})`;
  });
}, 120_000);

afterAll(async () => {
  await h?.close();
});

describe('public contact form', () => {
  it('stores a lead without sign-in; bots filling the honeypot are silently dropped', async () => {
    const ok = await h.call('POST', `${I}/public/leads`, null, {
      name: 'Priya Shah',
      email: 'Priya@Example.com',
      phone: '+91 98765 43210',
      company: 'Shah Realty',
      use_case: 'lead_qualification',
      monthly_minutes: '1000_10000',
      message: 'We call 300 leads a day.',
      source_page: '/pricing',
    });
    expect(ok.status).toBe(201);
    const bot = await h.call('POST', `${I}/public/leads`, null, {
      name: 'Bot',
      email: 'bot@spam.test',
      website: 'http://spam.example',
    });
    expect(bot.status).toBe(201);
    const rows = await withService(
      h.db.app,
      (tx) => tx`select name, email, language, status from callingagex.sales_leads`,
    );
    expect(rows).toEqual([
      { name: 'Priya Shah', email: 'priya@example.com', language: 'en', status: 'new' },
    ]);
    expect(
      (await h.call('POST', `${I}/public/leads`, null, { name: 'X', email: 'not-an-email' }))
        .status,
    ).toBe(400);
  });

  it('staff see and work leads; customers cannot', async () => {
    const list = await h.call('GET', `${I}/admin/leads`, support, undefined, aal2);
    expect(list.body.leads).toHaveLength(1);
    const id = list.body.leads[0].id;
    const counts = await h.call('GET', `${I}/admin/nav-counts`, support, undefined, aal2);
    expect(counts.body.leads).toBe(1);
    const res = await h.call(
      'PATCH',
      `${I}/admin/leads/${id}`,
      support,
      { status: 'contacted', staff_notes: 'Demo booked Tuesday', assign_to_me: true },
      aal2,
    );
    expect(res.body.lead).toMatchObject({ status: 'contacted' });
    const after = await h.call('GET', `${I}/admin/leads`, support, undefined, aal2);
    expect(after.body.leads[0]).toMatchObject({
      status: 'contacted',
      assignee_email: support.email,
      staff_notes: 'Demo booked Tuesday',
    });
    expect((await h.call('GET', `${I}/admin/leads`, customer, undefined, aal2)).status).toBe(404);
  });
});

describe('Turnstile verification', () => {
  it('accepts only a successful siteverify answer and fails closed', async () => {
    const ok = vi.fn(async () => new Response(JSON.stringify({ success: true })));
    const no = vi.fn(async () => new Response(JSON.stringify({ success: false })));
    const down = vi.fn(async () => {
      throw new Error('network');
    });
    expect(await turnstileVerifier('s', ok as unknown as typeof fetch)('tok', '1.2.3.4')).toBe(
      true,
    );
    expect(await turnstileVerifier('s', no as unknown as typeof fetch)('tok', '1.2.3.4')).toBe(
      false,
    );
    expect(await turnstileVerifier('s', down as unknown as typeof fetch)('tok', '1.2.3.4')).toBe(
      false,
    );
    expect(await turnstileVerifier('s', ok as unknown as typeof fetch)(undefined, '1.2.3.4')).toBe(
      false,
    );
  });
});
