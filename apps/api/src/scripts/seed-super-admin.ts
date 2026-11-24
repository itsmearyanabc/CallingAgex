/**
 * One-off: creates (or promotes) the first Calling Agex super admin.
 *
 *   pnpm --filter @agex/api seed:super-admin
 *
 * Reads SEED_SUPER_ADMIN_EMAIL / SEED_SUPER_ADMIN_PASSWORD from apps/api/.env.
 * - If the Supabase Auth user doesn't exist, it is created with that password (email pre-confirmed).
 * - If it exists, its password is NOT changed; it is only granted super_admin.
 * Additive only: never deletes or modifies anything else.
 */
import { createSql, withService } from '@agex/db';
import { parseEnv, postgresUrlSchema } from '@agex/shared';
import { z } from 'zod';
import { supabaseAuthAdmin } from '../lib/auth-admin';

const env = parseEnv(
  z.object({
    DATABASE_URL: postgresUrlSchema,
    SUPABASE_URL: z.string().url(),
    SUPABASE_SECRET_KEY: z.string().min(20),
    SEED_SUPER_ADMIN_EMAIL: z.string().trim().toLowerCase().email(),
    SEED_SUPER_ADMIN_PASSWORD: z.string().min(10, 'Use at least 10 characters'),
  }),
);

const authAdmin = supabaseAuthAdmin(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY);
const sql = createSql(env.DATABASE_URL, { appName: 'agex-seed', max: 1 });

try {
  let user = await authAdmin.findUserByEmail(env.SEED_SUPER_ADMIN_EMAIL);
  let created = false;
  if (!user) {
    user = await authAdmin.createUser(env.SEED_SUPER_ADMIN_EMAIL, env.SEED_SUPER_ADMIN_PASSWORD);
    created = true;
  }
  const target = user;
  await withService(sql, async (tx) => {
    await tx`insert into callingagex.profiles (id, email) values (${target.id}, ${target.email})
             on conflict (id) do nothing`;
    await tx`insert into callingagex.platform_staff (user_id, role)
             values (${target.id}, 'super_admin')
             on conflict (user_id) do update set role = 'super_admin', is_active = true`;
    await tx`insert into callingagex.audit_logs (actor_type, action, target_type, target_id, after)
             values ('system', 'admin.super_admin_seeded', 'user', ${target.id},
                     ${tx.json({ email: target.email, auth_user_created: created })})`;
  });
  process.stdout.write(
    `Super admin ready: ${target.email} (${created ? 'new account created' : 'existing account promoted'}).\n` +
      'Next: sign in at /admin/login and set up two-factor authentication.\n',
  );
} catch (err) {
  process.stderr.write(`Seeding failed: ${(err as Error).message}\n`);
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
