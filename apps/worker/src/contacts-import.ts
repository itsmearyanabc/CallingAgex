import { notify, withService, type Sql } from '@agex/db';
import { normalizeIndianPhone, parseCsv } from '@agex/shared';
import type { JobLogger } from './jobs';

const BATCH = 1000;
const MAX_REPORT_ROWS = 1000;

interface ImportRow {
  id: string;
  org_id: string;
  list_id: string | null;
  status: string;
  raw_csv: string | null;
  column_mapping: { phone: number; name?: number | null; email?: number | null };
  options: { consent_status?: 'unknown' | 'obtained'; consent_source?: string | null };
  created_by: string;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * contacts.import — parses the uploaded CSV, normalises phone numbers (+91), de-duplicates,
 * upserts contacts in batches, adds them to the list, and writes a row-level report.
 * The raw file is deleted when done.
 */
export async function importContacts(sql: Sql, importId: string, log: JobLogger) {
  const [imp] = await sql<ImportRow[]>`
    update callingagex.contact_imports set status = 'processing', started_at = now()
    where id = ${importId} and status = 'queued'
    returning id, org_id, list_id, status, raw_csv, column_mapping, options, created_by`;
  if (!imp) return 'skipped';

  try {
    const rows = parseCsv(imp.raw_csv ?? '');
    const data = rows.slice(1); // first row is the header
    const map = imp.column_mapping;
    const report: { row: number; value: string; reason: string }[] = [];
    const seen = new Set<string>();
    const valid: { phone: string; name: string | null; email: string | null }[] = [];
    let invalid = 0;
    let duplicates = 0;

    data.forEach((cells, index) => {
      const rowNo = index + 2; // 1-based, after the header
      const rawPhone = (cells[map.phone] ?? '').trim();
      const phone = normalizeIndianPhone(rawPhone);
      if (!phone.ok) {
        invalid++;
        if (report.length < MAX_REPORT_ROWS) {
          report.push({
            row: rowNo,
            value: rawPhone.slice(0, 40),
            reason:
              phone.reason === 'country_not_allowed'
                ? 'Not an Indian number'
                : phone.reason === 'empty'
                  ? 'Empty'
                  : 'Invalid number',
          });
        }
        return;
      }
      if (seen.has(phone.e164)) {
        duplicates++;
        return;
      }
      seen.add(phone.e164);
      const name = map.name != null ? (cells[map.name] ?? '').trim().slice(0, 120) || null : null;
      const emailRaw = map.email != null ? (cells[map.email] ?? '').trim().toLowerCase() : '';
      valid.push({
        phone: phone.e164,
        name,
        email: EMAIL.test(emailRaw) && emailRaw.length <= 200 ? emailRaw : null,
      });
    });

    let imported = 0;
    let updated = 0;
    const consent = imp.options.consent_status === 'obtained' ? 'obtained' : 'unknown';
    const consentSource = imp.options.consent_source ?? null;
    for (let i = 0; i < valid.length; i += BATCH) {
      const batch = valid.slice(i, i + BATCH);
      await withService(sql, async (tx) => {
        const result = await tx<{ id: string; inserted: boolean }[]>`
          insert into callingagex.contacts (org_id, phone_e164, name, email, consent_status, consent_source, consent_at)
          select ${imp.org_id}, p, n, e, ${consent}, ${consentSource}, ${consent === 'obtained' ? tx`now()` : null}
          from unnest(${tx.array(batch.map((b) => b.phone))}::text[],
                      ${tx.array(batch.map((b) => b.name ?? ''))}::text[],
                      ${tx.array(batch.map((b) => b.email ?? ''))}::text[]) as t(p, n, e)
          on conflict (org_id, phone_e164) where deleted_at is null do update
            set name = coalesce(nullif(excluded.name, ''), callingagex.contacts.name),
                email = coalesce(nullif(excluded.email, '')::extensions.citext, callingagex.contacts.email),
                consent_status = case when excluded.consent_status = 'obtained' and callingagex.contacts.consent_status = 'unknown'
                                      then 'obtained' else callingagex.contacts.consent_status end,
                consent_source = coalesce(callingagex.contacts.consent_source, excluded.consent_source),
                consent_at = coalesce(callingagex.contacts.consent_at, excluded.consent_at)
          returning id, (xmax = 0) as inserted`;
        // Empty strings from the unnest above become NULL for new rows too.
        await tx`update callingagex.contacts set name = nullif(name, ''), email = nullif(email, '')
                 where id = any(${tx.array(result.map((r) => r.id))}::uuid[]) and (name = '' or email = '')`;
        imported += result.filter((r) => r.inserted).length;
        updated += result.filter((r) => !r.inserted).length;
        if (imp.list_id) {
          await tx`insert into callingagex.contact_list_members (list_id, contact_id, org_id)
                   select ${imp.list_id}, id, ${imp.org_id} from unnest(${tx.array(result.map((r) => r.id))}::uuid[]) as id
                   on conflict do nothing`;
        }
      });
    }

    const [suppressed] = await sql<{ n: number }[]>`
      select count(*)::int as n from callingagex.suppression_entries
      where (org_id = ${imp.org_id} or org_id is null) and phone_e164 = any(${sql.array([...seen])}::text[])`;

    await sql`
      update callingagex.contact_imports
         set status = 'completed', finished_at = now(), raw_csv = null, total_rows = ${data.length},
             imported = ${imported}, updated = ${updated}, invalid = ${invalid}, duplicate_in_file = ${duplicates},
             suppressed = ${suppressed!.n}, report = ${sql.json(report)}
       where id = ${importId}`;
    await notify(sql, {
      orgId: imp.org_id,
      userId: imp.created_by,
      type: 'contacts.import_finished',
      title: `Import finished: ${imported} new, ${updated} updated`,
      body: invalid ? `${invalid} rows had invalid numbers.` : undefined,
      link: '/app/contacts',
      severity: invalid ? 'warning' : 'success',
    });
    log.info({ importId, imported, updated, invalid, duplicates }, 'contact import finished');
    return 'completed';
  } catch (err) {
    log.error({ err, importId }, 'contact import failed');
    await sql`update callingagex.contact_imports
              set status = 'failed', finished_at = now(), raw_csv = null,
                  error = 'The file could not be processed. Check it is a valid CSV and try again.'
              where id = ${importId}`;
    return 'failed';
  }
}
