import type { Tx } from '@agex/db';
import type { FastifyRequest } from 'fastify';
import { clientIp } from './request';

export interface AuditEntry {
  actorType: 'customer' | 'staff' | 'system';
  actorUserId: string | null;
  orgId?: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  reason?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

/** Writes an audit row inside the caller's transaction, so it commits or rolls back with the change. */
export async function writeAudit(
  tx: Tx,
  request: FastifyRequest | null,
  entry: AuditEntry,
): Promise<void> {
  const userAgent = request?.headers['user-agent'];
  await tx`
    insert into callingagex.audit_logs
      (actor_type, actor_user_id, org_id, action, target_type, target_id, reason,
       before, after, ip, user_agent, request_id)
    values (
      ${entry.actorType}, ${entry.actorUserId}, ${entry.orgId ?? null}, ${entry.action},
      ${entry.targetType ?? null}, ${entry.targetId ?? null}, ${entry.reason ?? null},
      ${entry.before ? tx.json(entry.before as never) : null},
      ${entry.after ? tx.json(entry.after as never) : null},
      ${request ? clientIp(request) : null},
      ${typeof userAgent === 'string' ? userAgent.slice(0, 300) : null},
      ${request?.id ?? null}
    )`;
}
