import type { Tx } from '@agex/db';
import { AppError, JOBS, normalizeIndianPhone } from '@agex/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../auth/hooks';
import { writeAudit } from '../lib/audit';
import { decodeCursor, encodeCursor, parseId } from '../lib/request';
import type { Services } from '../services';
import { orgWrite } from './agents';
import { inOrg } from './orgs';

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

function phoneOrThrow(input: string): string {
  const phone = normalizeIndianPhone(input);
  if (!phone.ok) {
    throw new AppError(
      'validation_failed',
      phone.reason === 'country_not_allowed'
        ? 'Only Indian numbers are supported for now.'
        : 'Enter a valid Indian phone number.',
    );
  }
  return phone.e164;
}

/** Adds a number to the organization's do-not-call list and marks the contact opted out. */
export async function suppress(
  tx: Tx,
  orgId: string,
  phone: string,
  reason: 'opt_out' | 'manual' | 'dnd_request',
  source: 'customer' | 'call' | 'staff',
  userId: string | null,
  note?: string,
) {
  await tx`
    insert into callingagex.suppression_entries (org_id, phone_e164, reason, source, note, created_by)
    values (${orgId}, ${phone}, ${reason}, ${source}, ${note ?? null}, ${userId})
    on conflict do nothing`;
  await tx`update callingagex.contacts set opted_out_at = coalesce(opted_out_at, now())
           where org_id = ${orgId} and phone_e164 = ${phone} and deleted_at is null`;
}

const contactSchema = z
  .object({
    phone: z.string().min(5).max(30),
    name: z.string().trim().max(120).nullable().optional(),
    email: z.string().trim().toLowerCase().email().nullable().optional(),
    consent_status: z.enum(['unknown', 'obtained', 'withdrawn']).optional(),
    consent_source: z.string().trim().max(200).nullable().optional(),
    list_ids: z.array(z.string().uuid()).max(20).optional(),
  })
  .strict();

export const contactRoutes: FastifyPluginAsync<{ services: Services }> = async (
  app,
  { services },
) => {
  app.addHook('preHandler', authenticate(services.verifyToken));

  // ------------------------------------------------------------------------------ contacts
  app.get<{
    Params: { orgId: string };
    Querystring: { q?: string; list_id?: string; cursor?: string; limit?: string };
  }>('/orgs/:orgId/contacts', async (request) => {
    const q = z.string().trim().max(100).optional().parse(request.query.q) || null;
    const listId = request.query.list_id ? parseId(request.query.list_id, 'List') : null;
    const limit = z.coerce.number().int().min(1).max(200).default(50).parse(request.query.limit);
    const after = decodeCursor(
      request.query.cursor,
      z.object({ c: z.string(), i: z.string().uuid() }),
    );
    return inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'contacts.view' },
      async (tx, ctx) => {
        const digits = q ? q.replace(/\D/g, '') : '';
        const rows = await tx<{ id: string; created_at: Date }[]>`
          select c.id, c.phone_e164, c.name, c.email, c.consent_status, c.opted_out_at, c.last_call_status,
                 c.last_called_at, c.call_count, c.created_at
          from callingagex.contacts c
          where c.org_id = ${ctx.orgId} and c.deleted_at is null
            ${listId ? tx`and exists (select 1 from callingagex.contact_list_members m where m.contact_id = c.id and m.list_id = ${listId})` : tx``}
            ${q ? tx`and (c.name ilike ${`%${q}%`} ${digits.length >= 3 ? tx`or c.phone_e164 like ${`%${digits}%`}` : tx``})` : tx``}
            ${after ? tx`and (c.created_at, c.id) < (${after.c}::timestamptz, ${after.i}::uuid)` : tx``}
          order by c.created_at desc, c.id desc
          limit ${limit + 1}`;
        const page = rows.slice(0, limit);
        const last = page[page.length - 1];
        const [total] = await tx<{ n: number }[]>`
          select count(*)::int as n from callingagex.contacts where org_id = ${ctx.orgId} and deleted_at is null`;
        return {
          items: page,
          total: total!.n,
          next_cursor:
            rows.length > limit && last
              ? encodeCursor({ c: last.created_at.toISOString(), i: last.id })
              : null,
        };
      },
    );
  });

  app.post<{ Params: { orgId: string } }>('/orgs/:orgId/contacts', async (request, reply) => {
    const body = contactSchema.parse(request.body ?? {});
    const phone = phoneOrThrow(body.phone);
    const contact = await orgWrite(
      services,
      request,
      request.params.orgId,
      'contacts.manage',
      async (tx, ctx) => {
        const [row] = await tx<{ id: string }[]>`
        insert into callingagex.contacts (org_id, phone_e164, name, email, consent_status, consent_source, consent_at)
        values (${ctx.orgId}, ${phone}, ${body.name ?? null}, ${body.email ?? null}, ${body.consent_status ?? 'unknown'},
                ${body.consent_source ?? null}, ${body.consent_status === 'obtained' ? new Date() : null})
        on conflict (org_id, phone_e164) where deleted_at is null do nothing
        returning id, phone_e164, name, email, consent_status`;
        if (!row) throw new AppError('conflict', 'This number is already in your contacts.');
        for (const listId of body.list_ids ?? []) {
          await tx`insert into callingagex.contact_list_members (list_id, contact_id, org_id)
                 select id, ${row.id}, org_id from callingagex.contact_lists
                 where id = ${listId} and org_id = ${ctx.orgId} and archived_at is null
                 on conflict do nothing`;
        }
        return row;
      },
    );
    return reply.status(201).send({ contact });
  });

  app.patch<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/contacts/:id',
    async (request) => {
      const id = parseId(request.params.id, 'Contact');
      const body = contactSchema.omit({ phone: true, list_ids: true }).parse(request.body ?? {});
      return orgWrite(
        services,
        request,
        request.params.orgId,
        'contacts.manage',
        async (tx, ctx) => {
          const [row] = await tx`
        update callingagex.contacts
           set name = ${body.name === undefined ? tx`name` : body.name},
               email = ${body.email === undefined ? tx`email` : body.email},
               consent_status = ${body.consent_status ?? tx`consent_status`},
               consent_source = ${body.consent_source === undefined ? tx`consent_source` : body.consent_source},
               consent_at = ${body.consent_status === 'obtained' ? tx`coalesce(consent_at, now())` : tx`consent_at`}
         where id = ${id} and org_id = ${ctx.orgId} and deleted_at is null
        returning id, phone_e164, name, email, consent_status`;
          if (!row) throw new AppError('not_found', 'Contact not found');
          return { contact: row };
        },
      );
    },
  );

  /** Removes a contact (soft delete; personal data is purged by the retention job). */
  app.delete<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/contacts/:id',
    async (request, reply) => {
      const id = parseId(request.params.id, 'Contact');
      await orgWrite(
        services,
        request,
        request.params.orgId,
        'contacts.manage',
        async (tx, ctx) => {
          const [row] = await tx`
        update callingagex.contacts set deleted_at = now(), name = null, email = null, attributes = '{}'::jsonb
        where id = ${id} and org_id = ${ctx.orgId} and deleted_at is null returning id`;
          if (!row) throw new AppError('not_found', 'Contact not found');
          await tx`delete from callingagex.contact_list_members where contact_id = ${id}`;
          await writeAudit(tx, request, {
            actorType: 'customer',
            actorUserId: ctx.auth.userId,
            orgId: ctx.orgId,
            action: 'contact.deleted',
            targetType: 'contact',
            targetId: id,
          });
        },
      );
      return reply.status(204).send();
    },
  );

  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/contacts/:id/opt-out',
    async (request) => {
      const id = parseId(request.params.id, 'Contact');
      return orgWrite(services, request, request.params.orgId, 'contacts.view', async (tx, ctx) => {
        const [contact] = await tx<{ phone_e164: string }[]>`
        select phone_e164 from callingagex.contacts where id = ${id} and org_id = ${ctx.orgId} and deleted_at is null`;
        if (!contact) throw new AppError('not_found', 'Contact not found');
        await suppress(tx, ctx.orgId, contact.phone_e164, 'opt_out', 'customer', ctx.auth.userId);
        return { opted_out: true };
      });
    },
  );

  // ------------------------------------------------------------------------------ lists
  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/lists', async (request) =>
    inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'contacts.view' },
      async (tx, ctx) => {
        const lists = await tx`
        select l.id, l.name, l.description, l.created_at,
               (select count(*)::int from callingagex.contact_list_members m
                  join callingagex.contacts c on c.id = m.contact_id and c.deleted_at is null
                 where m.list_id = l.id) as contact_count
        from callingagex.contact_lists l
        where l.org_id = ${ctx.orgId} and l.archived_at is null order by l.created_at desc`;
        return { lists };
      },
    ),
  );

  app.post<{ Params: { orgId: string } }>('/orgs/:orgId/lists', async (request, reply) => {
    const body = z
      .object({
        name: z.string().trim().min(1).max(100),
        description: z.string().trim().max(500).optional(),
      })
      .strict()
      .parse(request.body ?? {});
    const list = await orgWrite(
      services,
      request,
      request.params.orgId,
      'contacts.manage',
      async (tx, ctx) => {
        const [row] = await tx`
        insert into callingagex.contact_lists (org_id, name, description, created_by)
        values (${ctx.orgId}, ${body.name}, ${body.description ?? null}, ${ctx.auth.userId})
        returning id, name, description, created_at`;
        return row;
      },
    );
    return reply.status(201).send({ list });
  });

  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/lists/:id/archive',
    async (request) => {
      const id = parseId(request.params.id, 'List');
      return orgWrite(
        services,
        request,
        request.params.orgId,
        'contacts.manage',
        async (tx, ctx) => {
          const [row] = await tx`update callingagex.contact_lists set archived_at = now()
                             where id = ${id} and org_id = ${ctx.orgId} and archived_at is null returning id`;
          if (!row) throw new AppError('not_found', 'List not found');
          return { archived: true };
        },
      );
    },
  );

  app.post<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/lists/:id/members',
    async (request) => {
      const id = parseId(request.params.id, 'List');
      const body = z
        .object({
          add: z.array(z.string().uuid()).max(1000).optional(),
          remove: z.array(z.string().uuid()).max(1000).optional(),
        })
        .strict()
        .parse(request.body ?? {});
      return orgWrite(
        services,
        request,
        request.params.orgId,
        'contacts.manage',
        async (tx, ctx) => {
          const [list] =
            await tx`select 1 from callingagex.contact_lists where id = ${id} and org_id = ${ctx.orgId} and archived_at is null`;
          if (!list) throw new AppError('not_found', 'List not found');
          if (body.add?.length) {
            await tx`insert into callingagex.contact_list_members (list_id, contact_id, org_id)
                 select ${id}, c.id, c.org_id from callingagex.contacts c
                 where c.id = any(${tx.array(body.add)}::uuid[]) and c.org_id = ${ctx.orgId} and c.deleted_at is null
                 on conflict do nothing`;
          }
          if (body.remove?.length) {
            await tx`delete from callingagex.contact_list_members
                 where list_id = ${id} and contact_id = any(${tx.array(body.remove)}::uuid[])`;
          }
          return { ok: true };
        },
      );
    },
  );

  // ------------------------------------------------------------------------------ imports
  app.post<{ Params: { orgId: string } }>(
    '/orgs/:orgId/imports',
    { bodyLimit: MAX_IMPORT_BYTES + 64 * 1024 },
    async (request, reply) => {
      const body = z
        .object({
          file_name: z.string().trim().min(1).max(200),
          csv: z.string().min(1).max(MAX_IMPORT_BYTES),
          mapping: z
            .object({
              phone: z.number().int().min(0).max(200),
              name: z.number().int().min(0).max(200).nullable().optional(),
              email: z.number().int().min(0).max(200).nullable().optional(),
            })
            .strict(),
          list_id: z.string().uuid().optional(),
          new_list_name: z.string().trim().min(1).max(100).optional(),
          consent_status: z.enum(['unknown', 'obtained']).default('unknown'),
          consent_source: z.string().trim().max(200).optional(),
        })
        .strict()
        .parse(request.body ?? {});
      const result = await orgWrite(
        services,
        request,
        request.params.orgId,
        'contacts.manage',
        async (tx, ctx) => {
          const [settings] = await tx<
            { max: number }[]
          >`select max_import_rows as max from callingagex.platform_settings where id = 1`;
          const lines = body.csv.split(/\r\n|\n|\r/).filter((l) => l.trim()).length - 1;
          if (lines > settings!.max) {
            throw new AppError(
              'validation_failed',
              `Files can have up to ${settings!.max.toLocaleString('en-IN')} rows.`,
            );
          }
          let listId = body.list_id ?? null;
          if (listId) {
            const [list] =
              await tx`select 1 from callingagex.contact_lists where id = ${listId} and org_id = ${ctx.orgId} and archived_at is null`;
            if (!list) throw new AppError('not_found', 'List not found');
          } else if (body.new_list_name) {
            const [list] = await tx<{ id: string }[]>`
            insert into callingagex.contact_lists (org_id, name, created_by)
            values (${ctx.orgId}, ${body.new_list_name}, ${ctx.auth.userId}) returning id`;
            listId = list!.id;
          }
          const [row] = await tx<{ id: string }[]>`
          insert into callingagex.contact_imports (org_id, list_id, file_name, column_mapping, options, raw_csv, total_rows, created_by)
          values (${ctx.orgId}, ${listId}, ${body.file_name}, ${tx.json(body.mapping)},
                  ${tx.json({ consent_status: body.consent_status, consent_source: body.consent_source ?? null })},
                  ${body.csv}, ${Math.max(0, lines)}, ${ctx.auth.userId})
          returning id`;
          await writeAudit(tx, request, {
            actorType: 'customer',
            actorUserId: ctx.auth.userId,
            orgId: ctx.orgId,
            action: 'contacts.import_started',
            targetType: 'contact_import',
            targetId: row!.id,
            after: { file_name: body.file_name, rows: lines },
          });
          return { id: row!.id, list_id: listId };
        },
      );
      await services.jobs.send(JOBS.contactsImport, { importId: result.id });
      return reply.status(202).send({ import: { ...result, status: 'queued' } });
    },
  );

  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/imports', async (request) =>
    inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'contacts.manage' },
      async (tx, ctx) => {
        const imports = await tx`
        select id, list_id, file_name, status, total_rows, imported, updated, invalid, duplicate_in_file,
               suppressed, error, created_at, finished_at
        from callingagex.contact_imports where org_id = ${ctx.orgId} order by created_at desc limit 20`;
        return { imports };
      },
    ),
  );

  app.get<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/imports/:id',
    async (request) => {
      const id = parseId(request.params.id, 'Import');
      return inOrg(
        services,
        request,
        request.params.orgId,
        { permission: 'contacts.manage' },
        async (tx, ctx) => {
          const [row] = await tx`
        select id, list_id, file_name, status, total_rows, imported, updated, invalid, duplicate_in_file,
               suppressed, report, error, created_at, started_at, finished_at
        from callingagex.contact_imports where id = ${id} and org_id = ${ctx.orgId}`;
          if (!row) throw new AppError('not_found', 'Import not found');
          return { import: row };
        },
      );
    },
  );

  // ------------------------------------------------------------------------------ do-not-call list
  app.get<{ Params: { orgId: string } }>('/orgs/:orgId/suppression', async (request) =>
    inOrg(
      services,
      request,
      request.params.orgId,
      { permission: 'contacts.view' },
      async (tx, ctx) => {
        const entries = await tx`
        select id, phone_e164, reason, source, note, created_at from callingagex.suppression_entries
        where org_id = ${ctx.orgId} order by created_at desc limit 500`;
        return { entries };
      },
    ),
  );

  app.post<{ Params: { orgId: string } }>('/orgs/:orgId/suppression', async (request, reply) => {
    const body = z
      .object({
        phones: z.array(z.string().min(5).max(30)).min(1).max(1000),
        note: z.string().trim().max(500).optional(),
      })
      .strict()
      .parse(request.body ?? {});
    const phones = body.phones.map((p) => normalizeIndianPhone(p));
    const valid = [...new Set(phones.filter((p) => p.ok).map((p) => (p as { e164: string }).e164))];
    await orgWrite(services, request, request.params.orgId, 'contacts.manage', async (tx, ctx) => {
      for (const phone of valid)
        await suppress(tx, ctx.orgId, phone, 'manual', 'customer', ctx.auth.userId, body.note);
    });
    return reply
      .status(201)
      .send({ added: valid.length, invalid: phones.length - phones.filter((p) => p.ok).length });
  });

  app.delete<{ Params: { orgId: string; id: string } }>(
    '/orgs/:orgId/suppression/:id',
    async (request, reply) => {
      const id = parseId(request.params.id, 'Entry');
      await orgWrite(
        services,
        request,
        request.params.orgId,
        'contacts.manage',
        async (tx, ctx) => {
          const [row] = await tx<{ phone_e164: string }[]>`
        delete from callingagex.suppression_entries where id = ${id} and org_id = ${ctx.orgId} returning phone_e164`;
          if (!row) throw new AppError('not_found', 'Entry not found');
          await tx`update callingagex.contacts set opted_out_at = null where org_id = ${ctx.orgId} and phone_e164 = ${row.phone_e164}`;
          await writeAudit(tx, request, {
            actorType: 'customer',
            actorUserId: ctx.auth.userId,
            orgId: ctx.orgId,
            action: 'suppression.removed',
            targetType: 'suppression',
            targetId: id,
          });
        },
      );
      return reply.status(204).send();
    },
  );
};
