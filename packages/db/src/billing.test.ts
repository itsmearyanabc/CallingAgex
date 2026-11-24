import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSql, withService, withUser, type Sql } from './index';
import { startTestDatabase, type TestDatabase } from './testing';

/**
 * Money correctness: prepaid minutes, holds, usage, overruns, purchases, GST and invariants —
 * against a real Postgres with the production migrations.
 */

let db: TestDatabase;
let wide: Sql; // a bigger pool for concurrency tests (10 + 4 stays under the role's 15-connection cap)
const staff = randomUUID();

async function newOrg(stateCode: string | null = '27'): Promise<{ id: string; owner: string }> {
  const owner = randomUUID();
  const id = await withService(db.app, async (tx) => {
    const [org] = await tx<{ id: string }[]>`
      insert into callingagex.organizations (name, slug, created_by, state_code)
      values ('Test Org', ${'org-' + randomUUID().slice(0, 8)}, ${owner}, ${stateCode}) returning id`;
    await tx`insert into callingagex.org_members (org_id, user_id, role) values (${org!.id}, ${owner}, 'owner')`;
    await tx`insert into callingagex.org_settings (org_id) values (${org!.id})`;
    return org!.id;
  });
  return { id, owner };
}

async function wallet(orgId: string) {
  const [w] = await db.app<
    { available_minutes: number; held_minutes: number; deficit_minutes: number }[]
  >`
    select available_minutes, held_minutes, deficit_minutes from callingagex.wallets where org_id = ${orgId}`;
  return w!;
}

async function credit(orgId: string, minutes: number, rate = 500, key = randomUUID()) {
  await db.app`select callingagex.credit_minutes(${orgId}, 'grant', ${minutes}, ${rate}, null,
               ${key}, 'grant_credit', 'staff', ${staff}, 'test')`;
}

async function reserve(orgId: string, minutes: number, key = randomUUID(), sql: Sql = db.app) {
  const [row] = await sql<{ hold: string }[]>`
    select callingagex.reserve_minutes(${orgId}, ${minutes}, 'campaign_chunk', null, ${key}) as hold`;
  return row!.hold;
}

async function settle(
  orgId: string,
  hold: string | null,
  minutes: number,
  key: string = randomUUID(),
) {
  await db.app`select callingagex.settle_usage(${orgId}, ${hold}, ${randomUUID()}, ${minutes}, 250, ${key})`;
}

async function invariants(): Promise<unknown[]> {
  return [...(await db.app`select * from callingagex.check_wallet_invariants()`)];
}

async function recordPurchase(
  orgId: string,
  minutes: number,
  rate = 500,
  reference: string | null = null,
) {
  const subtotal = minutes * rate;
  const gst = Math.floor((subtotal * 1800 + 5000) / 10000);
  const [p] = await db.app<{ id: string }[]>`
    insert into callingagex.purchases (org_id, minutes, rate_paise, subtotal_paise, gst_rate_bp,
      gst_paise, total_paise, payment_method, payment_reference, recorded_by)
    values (${orgId}, ${minutes}, ${rate}, ${subtotal}, 1800, ${gst}, ${subtotal + gst}, 'upi',
            ${reference}, ${staff}) returning id`;
  return p!.id;
}

beforeAll(async () => {
  db = await startTestDatabase();
  wide = createSql(db.appUrl, { appName: 'agex-test-wide', max: 10 });
  await db.app`update callingagex.platform_settings
               set company_state_code = '27', company_legal_name = 'ARMEDIAS', receipt_prefix = 'AGX'`;
}, 120_000);

afterAll(async () => {
  await wide?.end({ timeout: 5 });
  await db?.stop();
});

describe('GST and price math', () => {
  it('computes 18% GST in paise, rounded half-up', async () => {
    const [r] = await db.app<{ a: string; b: string; c: string }[]>`
      select callingagex.gst_paise(500000, 1800) as a,
             callingagex.gst_paise(50000, 1800) as b,
             callingagex.gst_paise(1, 1800) as c`;
    expect([Number(r!.a), Number(r!.b), Number(r!.c)]).toEqual([90000, 9000, 0]);
  });

  it('the database rejects a purchase whose totals do not add up', async () => {
    const { id } = await newOrg();
    await expect(
      db.app`insert into callingagex.purchases (org_id, minutes, rate_paise, subtotal_paise, gst_rate_bp,
               gst_paise, total_paise, payment_method, recorded_by)
             values (${id}, 1000, 500, 500000, 1800, 90000, 500001, 'upi', ${staff})`,
    ).rejects.toThrow(/purchases_total_math/);
    await expect(
      db.app`insert into callingagex.purchases (org_id, minutes, rate_paise, subtotal_paise, gst_rate_bp,
               gst_paise, total_paise, payment_method, recorded_by)
             values (${id}, 1000, 500, 500000, 1800, 80000, 580000, 'upi', ${staff})`,
    ).rejects.toThrow(/purchases_gst_math/);
  });
});

describe('purchases', () => {
  it('confirming credits the minutes once, with a CGST+SGST split and a receipt number', async () => {
    const { id } = await newOrg('27');
    const purchase = await recordPurchase(id, 1000, 500, 'UTR-1001');
    const [p] = await db.app<
      Record<string, unknown>[]
    >`select * from callingagex.confirm_purchase(${purchase}, ${staff})`;
    expect(p).toMatchObject({
      status: 'confirmed',
      gst_type: 'cgst_sgst',
      total_paise: '590000',
      cgst_paise: '45000',
      sgst_paise: '45000',
      igst_paise: '0',
    });
    expect(p!.receipt_number).toMatch(/^AGX\/\d{4}-\d{2}\/00001$/);
    expect((await wallet(id)).available_minutes).toBe(1000);

    // Confirming again changes nothing.
    await db.app`select * from callingagex.confirm_purchase(${purchase}, ${staff})`;
    expect((await wallet(id)).available_minutes).toBe(1000);
  });

  it('uses IGST for another state and numbers receipts without gaps', async () => {
    const { id } = await newOrg('29');
    const purchase = await recordPurchase(id, 100, 500, 'UTR-2002');
    const [p] = await db.app<
      Record<string, unknown>[]
    >`select * from callingagex.confirm_purchase(${purchase}, ${staff})`;
    expect(p).toMatchObject({ gst_type: 'igst', igst_paise: '9000', total_paise: '59000' });
    expect(p!.receipt_number).toMatch(/\/00002$/);
  });

  it('refuses to confirm without the customer state (GST cannot be split)', async () => {
    const { id } = await newOrg(null);
    const purchase = await recordPurchase(id, 100);
    await expect(
      db.app`select * from callingagex.confirm_purchase(${purchase}, ${staff})`,
    ).rejects.toThrow(/state must be set/);
  });

  it('the same payment reference cannot be recorded twice', async () => {
    const { id } = await newOrg();
    await recordPurchase(id, 100, 500, 'UPI-REF-77');
    await expect(recordPurchase(id, 100, 500, 'upi-ref-77')).rejects.toThrow(/duplicate key/);
  });

  it('voiding is allowed only while the minutes are unused', async () => {
    const { id } = await newOrg();
    const unused = await recordPurchase(id, 100);
    await db.app`select * from callingagex.confirm_purchase(${unused}, ${staff})`;
    await db.app`select * from callingagex.void_purchase(${unused}, ${staff}, 'Payment bounced')`;
    expect((await wallet(id)).available_minutes).toBe(0);

    const used = await recordPurchase(id, 100);
    await db.app`select * from callingagex.confirm_purchase(${used}, ${staff})`;
    await settle(id, null, 5);
    await expect(
      db.app`select * from callingagex.void_purchase(${used}, ${staff}, 'Changed mind')`,
    ).rejects.toThrow(/already used/);
  });

  it('enforces the two-person rule when switched on', async () => {
    await db.app`update callingagex.platform_settings set require_two_person_purchase = true`;
    const { id } = await newOrg();
    const purchase = await recordPurchase(id, 100);
    await expect(
      db.app`select * from callingagex.confirm_purchase(${purchase}, ${staff})`,
    ).rejects.toThrow(/another staff member/);
    await db.app`select * from callingagex.confirm_purchase(${purchase}, ${randomUUID()})`;
    await db.app`update callingagex.platform_settings set require_two_person_purchase = false`;
  });
});

describe('holds and usage', () => {
  it('a hold fails when the balance cannot cover it', async () => {
    const { id } = await newOrg();
    await credit(id, 10);
    await expect(reserve(id, 11)).rejects.toThrow(/insufficient minutes/);
    await reserve(id, 10);
    expect(await wallet(id)).toMatchObject({ available_minutes: 0, held_minutes: 10 });
  });

  it('50 simultaneous reservations never overspend', async () => {
    const { id } = await newOrg();
    await credit(id, 100);
    const results = await Promise.allSettled(
      Array.from({ length: 50 }, () => reserve(id, 3, randomUUID(), wide)),
    );
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    expect(ok).toBe(33);
    expect(await wallet(id)).toMatchObject({ available_minutes: 1, held_minutes: 99 });
  });

  it('reservations are idempotent per key', async () => {
    const { id } = await newOrg();
    await credit(id, 20);
    const key = randomUUID();
    const a = await reserve(id, 5, key);
    const b = await reserve(id, 5, key);
    expect(a).toBe(b);
    expect((await wallet(id)).held_minutes).toBe(5);
  });

  it('usage comes from the hold first, then the balance; leftovers are released', async () => {
    const { id } = await newOrg();
    await credit(id, 100);
    const hold = await reserve(id, 10);
    await settle(id, hold, 4);
    expect(await wallet(id)).toMatchObject({ available_minutes: 90, held_minutes: 6 });
    await settle(id, hold, 8); // 6 from the hold, 2 from available
    expect(await wallet(id)).toMatchObject({ available_minutes: 88, held_minutes: 0 });
    await db.app`select callingagex.release_hold(${hold})`;
    const [h] = await db.app`select status from callingagex.credit_holds where id = ${hold}`;
    expect(h!.status).toBe('settled');
  });

  it('a call is never charged twice', async () => {
    const { id } = await newOrg();
    await credit(id, 50);
    const key: string = `usage:${randomUUID()}`;
    await settle(id, null, 3, key);
    await settle(id, null, 3, key);
    expect((await wallet(id)).available_minutes).toBe(47);
  });

  it('revenue is exact when minutes bought at different prices are used (oldest first)', async () => {
    const { id } = await newOrg();
    await credit(id, 10, 500); // ₹5.00
    await credit(id, 10, 400); // ₹4.00
    await settle(id, null, 15);
    const [r] = await db.app<{ revenue: string; cost: string }[]>`
      select sum(revenue_paise) as revenue, sum(cost_paise) as cost
      from callingagex.ledger_entries where org_id = ${id} and entry_type = 'usage'`;
    expect(Number(r!.revenue)).toBe(10 * 500 + 5 * 400);
    expect(Number(r!.cost)).toBe(15 * 250);
  });

  it('an overrun becomes a deficit, blocks new holds, and is paid off by the next credit', async () => {
    const { id } = await newOrg();
    await credit(id, 5, 500);
    const hold = await reserve(id, 5);
    await settle(id, hold, 8); // a long call ran 3 minutes past the paid balance
    expect(await wallet(id)).toMatchObject({
      available_minutes: -3,
      held_minutes: 0,
      deficit_minutes: 3,
    });
    await expect(reserve(id, 1)).rejects.toThrow(/insufficient/);

    await credit(id, 100, 500);
    expect(await wallet(id)).toMatchObject({ available_minutes: 97, deficit_minutes: 0 });
    const [rec] = await db.app<{ revenue_paise: string }[]>`
      select revenue_paise from callingagex.ledger_entries
      where org_id = ${id} and entry_type = 'deficit_recovery'`;
    expect(Number(rec!.revenue_paise)).toBe(1500);
  });

  it('expired holds are released', async () => {
    const { id } = await newOrg();
    await credit(id, 10);
    await db.app`select callingagex.reserve_minutes(${id}, 4, 'test_call', null, ${randomUUID()}, interval '-1 minute')`;
    const [n] = await db.app<{ n: number }[]>`select callingagex.expire_holds() as n`;
    expect(n!.n).toBeGreaterThanOrEqual(1);
    expect(await wallet(id)).toMatchObject({ available_minutes: 10, held_minutes: 0 });
  });

  it('suspended organizations cannot reserve minutes', async () => {
    const { id } = await newOrg();
    await credit(id, 10);
    await db.app`update callingagex.organizations set status = 'suspended' where id = ${id}`;
    await expect(reserve(id, 1)).rejects.toThrow(/not active/);
  });
});

describe('adjustments and integrity', () => {
  it('staff can add free minutes and remove unused ones, with a reason', async () => {
    const { id } = await newOrg();
    await db.app`select callingagex.adjust_minutes(${id}, 50, 'Welcome bonus', ${staff}, ${randomUUID()})`;
    await expect(
      db.app`select callingagex.adjust_minutes(${id}, -60, 'Too much', ${staff}, ${randomUUID()})`,
    ).rejects.toThrow(/more than the available/);
    await db.app`select callingagex.adjust_minutes(${id}, -20, 'Correction', ${staff}, ${randomUUID()})`;
    expect((await wallet(id)).available_minutes).toBe(30);
    await expect(
      db.app`select callingagex.adjust_minutes(${id}, 5, 'x', ${staff}, ${randomUUID()})`,
    ).rejects.toThrow(/reason is required/);
  });

  it('the ledger cannot be edited or deleted', async () => {
    await expect(db.app`update callingagex.ledger_entries set minutes = 0`).rejects.toThrow(
      /append-only/,
    );
    await expect(db.app`delete from callingagex.ledger_entries`).rejects.toThrow(/append-only/);
  });

  it('wallet invariants hold after 1,000 random operations', async () => {
    const orgs = await Promise.all([newOrg(), newOrg(), newOrg()]);
    const holds: { org: string; hold: string }[] = [];
    let seed = 42;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let i = 0; i < 1000; i++) {
      const org = orgs[rand(orgs.length)]!.id;
      const op = rand(5);
      try {
        if (op === 0) await credit(org, 1 + rand(30), 300 + rand(300));
        else if (op === 1) holds.push({ org, hold: await reserve(org, 1 + rand(10)) });
        else if (op === 2) {
          const h = holds.length ? holds[rand(holds.length)]! : null;
          await settle(h?.org ?? org, h?.hold ?? null, rand(6));
        } else if (op === 3 && holds.length) {
          const [h] = holds.splice(rand(holds.length), 1);
          await db.app`select callingagex.release_hold(${h!.hold})`;
        } else {
          await settle(org, null, rand(4));
        }
      } catch (err) {
        if (!/insufficient/.test((err as Error).message)) throw err;
      }
    }
    expect(await invariants()).toEqual([]);
  }, 60_000);
});

describe('customer visibility (RLS)', () => {
  it('customers see their own wallet; only managers+ see the ledger and purchases', async () => {
    const a = await newOrg();
    const b = await newOrg();
    const viewer = randomUUID();
    await withService(
      db.app,
      (tx) => tx`
      insert into callingagex.org_members (org_id, user_id, role) values (${a.id}, ${viewer}, 'viewer')`,
    );
    await credit(a.id, 10);

    const own = await withUser(db.app, a.owner, (tx) => tx`select org_id from callingagex.wallets`);
    expect(own.map((r) => r.org_id)).toEqual([a.id]);
    const other = await withUser(
      db.app,
      a.owner,
      (tx) => tx`select 1 from callingagex.wallets where org_id = ${b.id}`,
    );
    expect(other).toHaveLength(0);

    const viewerLedger = await withUser(
      db.app,
      viewer,
      (tx) => tx`select 1 from callingagex.ledger_entries`,
    );
    expect(viewerLedger).toHaveLength(0);
    const ownerLedger = await withUser(
      db.app,
      a.owner,
      (tx) => tx`select 1 from callingagex.ledger_entries`,
    );
    expect(ownerLedger.length).toBeGreaterThan(0);

    await expect(
      withUser(
        db.app,
        a.owner,
        (tx) => tx`select callingagex.credit_minutes(${a.id}, 'grant', 1000, 0, null,
        ${randomUUID()}, 'grant_credit', 'customer', ${a.owner}, 'free money')`,
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      withUser(db.app, a.owner, (tx) => tx`select * from callingagex.minute_lots`),
    ).rejects.toThrow(/permission denied/);
  });

  it('customers only see active public plans', async () => {
    await db.app`insert into callingagex.plans (code, name, minutes, rate_paise, visibility, is_active) values
      ('starter-100', 'Starter', 100, 500, 'public', true),
      ('secret-deal', 'Secret', 5000, 400, 'hidden', true),
      ('old-plan', 'Old', 200, 600, 'public', false)`;
    const { owner } = await newOrg();
    const plans = await withUser(
      db.app,
      owner,
      (tx) => tx<{ code: string }[]>`select code from callingagex.plans`,
    );
    expect(plans.map((p) => p.code)).toEqual(['starter-100']);
  });
});
