import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withService } from './index';
import { startTestDatabase, type TestDatabase } from './testing';

let db: TestDatabase;
const actor = randomUUID();
let reseller: string;
let client: string;
let other: string;

async function org(type: 'direct' | 'reseller' | 'reseller_client', parent: string | null = null) {
  const [o] = await db.app<{ id: string }[]>`
    insert into callingagex.organizations (name, slug, created_by, type, parent_org_id)
    values ('Org', ${'o-' + randomUUID().slice(0, 8)}, ${actor}, ${type}, ${parent}) returning id`;
  await db.app`insert into callingagex.org_settings (org_id) values (${o!.id})`;
  return o!.id;
}

async function wallet(id: string) {
  const [w] = await db.app<{ available_minutes: number; deficit_minutes: number }[]>`
    select available_minutes, deficit_minutes from callingagex.wallets where org_id = ${id}`;
  return w!;
}

const transfer = (from: string, to: string, minutes: number, key: string = randomUUID()) =>
  db.app`select callingagex.transfer_minutes(${from}, ${to}, ${minutes}, ${key}, 'customer', ${actor}, 'test')`;

beforeAll(async () => {
  db = await startTestDatabase();
  reseller = await org('reseller');
  client = await org('reseller_client', reseller);
  const otherReseller = await org('reseller');
  other = await org('reseller_client', otherReseller);
  // Wholesale minutes bought in two lots at different prices.
  await db.app`select callingagex.credit_minutes(${reseller}, 'grant', 100, 350, null, 'lot-a', 'grant_credit', 'staff', ${actor}, 'a')`;
  await db.app`select callingagex.credit_minutes(${reseller}, 'grant', 100, 400, null, 'lot-b', 'grant_credit', 'staff', ${actor}, 'b')`;
}, 120_000);

afterAll(async () => {
  await db?.stop();
});

describe('reseller minute transfers', () => {
  it('moves minutes oldest-lot first and keeps each lot’s price', async () => {
    await transfer(reseller, client, 150, 'xfer-1');
    expect((await wallet(reseller)).available_minutes).toBe(50);
    expect((await wallet(client)).available_minutes).toBe(150);
    const lots = await db.app`
      select minutes_total, rate_paise, source from callingagex.minute_lots where org_id = ${client} order by rate_paise`;
    expect(lots).toEqual([
      { minutes_total: 100, rate_paise: 350, source: 'transfer' },
      { minutes_total: 50, rate_paise: 400, source: 'transfer' },
    ]);
    // Same key again: nothing moves twice.
    await transfer(reseller, client, 150, 'xfer-1');
    expect((await wallet(client)).available_minutes).toBe(150);
  });

  it('revenue is recognised at the reseller’s price when the client uses the minutes', async () => {
    await db.app`select callingagex.settle_usage(${client}, null, ${randomUUID()}, 120, 250, 'use-1')`;
    // Every usage entry is priced at the rate of the lot it came from (350 or 400 paise).
    const rows = await db.app<{ minutes: number; revenue: string; rate: number }[]>`
      select l.minutes, l.revenue_paise as revenue, m.rate_paise as rate
      from callingagex.ledger_entries l join callingagex.minute_lots m on m.id = l.lot_id
      where l.org_id = ${client} and l.entry_type = 'usage'`;
    expect(rows.reduce((n, r) => n + r.minutes, 0)).toBe(120);
    for (const r of rows) {
      expect(Number(r.revenue)).toBe(r.minutes * r.rate);
      expect([350, 400]).toContain(r.rate);
    }
  });

  it('a reseller can take unused minutes back; ledgers stay balanced', async () => {
    await transfer(client, reseller, 30);
    expect((await wallet(client)).available_minutes).toBe(0);
    expect((await wallet(reseller)).available_minutes).toBe(80);
    const problems = await db.app`select * from callingagex.check_wallet_invariants()`;
    expect(problems).toEqual([]);
  });

  it('refuses unrelated organizations, overdrafts and zero', async () => {
    await expect(transfer(reseller, other, 10)).rejects.toThrow(/own clients/);
    await expect(transfer(client, other, 1)).rejects.toThrow(/own clients/);
    await expect(transfer(reseller, client, 1000)).rejects.toThrow(/not enough/);
    await expect(transfer(reseller, client, 0)).rejects.toThrow(/positive/);
  });

  it('a client in deficit has it paid off by the incoming transfer', async () => {
    await db.app`select callingagex.settle_usage(${client}, null, ${randomUUID()}, 5, 250, 'use-2')`;
    expect((await wallet(client)).deficit_minutes).toBe(5);
    await transfer(reseller, client, 20);
    expect(await wallet(client)).toEqual({ available_minutes: 15, deficit_minutes: 0 });
    expect(await db.app`select * from callingagex.check_wallet_invariants()`).toEqual([]);
  });

  it('branding: one custom domain per reseller, valid colours and logos only', async () => {
    await withService(db.app, async (tx) => {
      await tx`insert into callingagex.org_branding (org_id, brand_name, primary_color, custom_domain)
               values (${reseller}, 'VoiceDesk', '#0f766e', 'app.voicedesk.in')`;
    });
    await expect(
      db.app`insert into callingagex.org_branding (org_id, brand_name, custom_domain)
             values (${client}, 'Copy', 'APP.voicedesk.in')`,
    ).rejects.toThrow(/duplicate|unique/);
    await expect(
      db.app`update callingagex.org_branding set primary_color = 'red' where org_id = ${reseller}`,
    ).rejects.toThrow(/check/);
    await expect(
      db.app`update callingagex.org_branding set logo_url = 'javascript:alert(1)' where org_id = ${reseller}`,
    ).rejects.toThrow(/check/);
  });
});
