import { withService, withUser } from '@agex/db';
import { LEGAL_DOCS, REQUIRED_LEGAL_DOCS, type LegalDoc } from '@agex/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../auth/hooks';
import { writeAudit } from '../lib/audit';
import { clientIp, requireAuth, setClause } from '../lib/request';
import type { Services } from '../services';

const updateMeSchema = z
  .object({
    full_name: z.string().trim().min(1).max(120).nullable().optional(),
    phone: z
      .string()
      .trim()
      .regex(/^\+[1-9][0-9]{6,14}$/, 'Use international format, e.g. +919876543210')
      .nullable()
      .optional(),
  })
  .strict();

export const meRoutes: FastifyPluginAsync<{ services: Services }> = async (app, { services }) => {
  const { sql } = services;
  app.addHook('preHandler', authenticate(services.verifyToken));

  /** Current user: profile (created on first call), organizations, staff role. */
  app.get('/me', async (request) => {
    const auth = requireAuth(request);
    const { profile, memberships, accepted } = await withUser(sql, auth.userId, async (tx) => {
      const [profile] = await tx`
        insert into callingagex.profiles (id, email, last_seen_at)
        values (${auth.userId}, ${auth.email}, now())
        on conflict (id) do update
          set email = excluded.email,
              last_seen_at = case
                when callingagex.profiles.last_seen_at is null
                  or callingagex.profiles.last_seen_at < now() - interval '5 minutes'
                then now() else callingagex.profiles.last_seen_at end
        returning id, email, full_name, phone, created_at`;
      const memberships = await tx<
        {
          id: string;
          name: string;
          slug: string;
          status: string;
          type: string;
          role: string;
          parent_org_id: string | null;
        }[]
      >`
        select o.id, o.name, o.slug, o.status, o.type, m.role, o.parent_org_id
        from callingagex.org_members m
        join callingagex.organizations o on o.id = m.org_id
        where m.user_id = ${auth.userId}
        order by o.name`;
      const accepted = await tx<{ doc: string; version: string }[]>`
        select doc, version from callingagex.terms_acceptances where user_id = ${auth.userId}`;
      return { profile, memberships, accepted };
    });
    const [staff] = await withService(
      sql,
      (tx) => tx`
        select role from callingagex.platform_staff
        where user_id = ${auth.userId} and is_active`,
    );
    // Reseller clients see their reseller's brand, never ours.
    const parents = [
      ...new Set(
        memberships.filter((m) => m.type === 'reseller_client').map((m) => m.parent_org_id!),
      ),
    ];
    const brands = parents.length
      ? await withService(
          sql,
          (tx) => tx<
            {
              org_id: string;
              brand_name: string;
              logo_url: string | null;
              primary_color: string | null;
              support_email: string | null;
              support_phone: string | null;
              website: string | null;
            }[]
          >`
            select org_id, brand_name, logo_url, primary_color, support_email, support_phone, website
            from callingagex.org_branding where org_id = any(${tx.array(parents)}::uuid[])`,
        )
      : [];
    const organizations = memberships.map(({ parent_org_id, ...m }) => {
      const b = brands.find((x) => x.org_id === parent_org_id);
      return {
        ...m,
        brand: b
          ? {
              partner_id: parent_org_id,
              name: b.brand_name,
              logo_url: b.logo_url,
              primary_color: b.primary_color,
              support_email: b.support_email,
              support_phone: b.support_phone,
              website: b.website,
            }
          : m.type === 'reseller_client'
            ? {
                partner_id: parent_org_id,
                name: 'Voice calling',
                logo_url: null,
                primary_color: null,
                support_email: null,
                support_phone: null,
                website: null,
              }
            : null,
      };
    });
    return {
      user: profile,
      aal: auth.aal,
      organizations,
      staff: staff ? { role: staff.role } : null,
      // Legal documents this person still has to accept (new account, or a new version).
      // People who only belong to reseller clients are covered by their reseller's agreement.
      legal_pending: (organizations.length > 0 &&
      organizations.every((o) => o.type === 'reseller_client')
        ? []
        : REQUIRED_LEGAL_DOCS
      )
        .filter(
          (doc) => !accepted.some((a) => a.doc === doc && a.version === LEGAL_DOCS[doc].version),
        )
        .map((doc) => ({ doc, ...LEGAL_DOCS[doc] })),
    };
  });

  /** Records acceptance of the current version of each listed document (with IP and browser). */
  app.post('/me/legal-acceptance', async (request) => {
    const auth = requireAuth(request);
    const { docs } = z
      .object({
        docs: z
          .array(z.enum(REQUIRED_LEGAL_DOCS as [LegalDoc, ...LegalDoc[]]))
          .min(1)
          .max(10),
      })
      .strict()
      .parse(request.body ?? {});
    const ua = String(request.headers['user-agent'] ?? '').slice(0, 300) || null;
    await withService(sql, async (tx) => {
      for (const doc of new Set(docs)) {
        await tx`
          insert into callingagex.terms_acceptances (user_id, doc, version, ip, user_agent)
          values (${auth.userId}, ${doc}, ${LEGAL_DOCS[doc].version}, ${clientIp(request)}, ${ua})
          on conflict do nothing`;
      }
    });
    return { ok: true };
  });

  app.patch('/me', async (request) => {
    const auth = requireAuth(request);
    const body = updateMeSchema.parse(request.body ?? {});
    const keys = Object.keys(body) as (keyof typeof body)[];
    if (keys.length === 0) return { updated: false };
    return withUser(sql, auth.userId, async (tx) => {
      const [profile] = await tx`
        update callingagex.profiles set ${setClause(tx, body)}
        where id = ${auth.userId}
        returning id, email, full_name, phone`;
      await writeAudit(tx, request, {
        actorType: 'customer',
        actorUserId: auth.userId,
        action: 'profile.updated',
        targetType: 'profile',
        targetId: auth.userId,
        after: body,
      });
      return { user: profile };
    });
  });
};
