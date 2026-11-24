import type { Sql, Tx } from './index';

export interface Notice {
  orgId: string;
  /** A specific person; omit to notify everyone in the org with at least `minRole`. */
  userId?: string | null;
  minRole?: 'viewer' | 'member' | 'manager' | 'admin' | 'owner';
  type: string;
  title: string;
  body?: string;
  link?: string;
  severity?: 'info' | 'success' | 'warning' | 'critical';
}

/** Adds an in-app notification (shown under the bell). Email delivery comes later. */
export async function notify(sql: Sql | Tx, n: Notice): Promise<void> {
  await sql`
    insert into callingagex.notifications (org_id, user_id, min_role, type, title, body, link, severity)
    values (${n.orgId}, ${n.userId ?? null}, ${n.minRole ?? 'viewer'}, ${n.type}, ${n.title.slice(0, 200)},
            ${n.body?.slice(0, 1000) ?? null}, ${n.link ?? null}, ${n.severity ?? 'info'})`;
}
