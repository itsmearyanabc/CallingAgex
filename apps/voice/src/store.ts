import { withService, type Sql } from '@agex/db';
import { agentDraftSchema, type AgentConfig } from '@agex/shared';
import type { CallStore } from './session';

export interface LoadedCall {
  voiceCallId: string;
  orgId: string;
  toNumber: string;
  config: AgentConfig;
  /** Contact details for {{variables}} and the model's context. */
  vars: Record<string, string>;
}

/** Loads what the agent needs for a call that is connected right now; null otherwise. */
export async function loadCall(sql: Sql, voiceCallId: string): Promise<LoadedCall | null> {
  const [row] = await withService(
    sql,
    (tx) => tx<
      {
        org_id: string;
        to_number: string;
        status: string;
        org_status: string;
        config: unknown;
        name: string | null;
        attributes: Record<string, unknown> | null;
        contact_vars: Record<string, unknown>;
      }[]
    >`
      select v.org_id, v.to_number, v.status, o.status as org_status, av.config,
             coalesce(r.name, c.name, v.contact_vars ->> 'name') as name, c.attributes, v.contact_vars
      from callingagex.voice_calls v
      join callingagex.organizations o on o.id = v.org_id
      join callingagex.agents a on a.id = v.agent_id
      join callingagex.agent_versions av on av.id = coalesce(v.agent_version_id, a.live_version_id, a.draft_version_id)
      left join callingagex.campaign_recipients r on r.id = v.recipient_id
      left join callingagex.contacts c on c.id = r.contact_id
      where v.id = ${voiceCallId}`,
  );
  if (!row || row.status !== 'in_progress' || row.org_status !== 'active') return null;
  const parsed = agentDraftSchema.safeParse(row.config);
  if (!parsed.success) return null;
  const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...(row.contact_vars ?? {}), ...(row.attributes ?? {}) })) {
    if (v !== null && v !== undefined && typeof v !== 'object') vars[k] = String(v);
  }
  if (row.name) {
    vars.name = row.name;
    vars.first_name = row.name.split(/\s+/)[0] ?? row.name;
  }
  return { voiceCallId, orgId: row.org_id, toNumber: row.to_number, config: parsed.data, vars };
}

export function createCallStore(sql: Sql): CallStore {
  return {
    async appendTurn(id, role, text) {
      await withService(
        sql,
        (tx) => tx`
          update callingagex.voice_calls
             set transcript = transcript || jsonb_build_array(jsonb_build_object('role', ${role}::text, 'text', ${text.slice(0, 2000)}::text, 'at', now()))
           where id = ${id}`,
      );
    },
    async saveAnswer(id, key, value) {
      await withService(
        sql,
        (tx) => tx`
          update callingagex.voice_calls
             set outcome = coalesce(outcome, '{}'::jsonb)
                   || jsonb_build_object('answers', coalesce(outcome -> 'answers', '{}'::jsonb) || jsonb_build_object(${key.slice(0, 40)}::text, ${value.slice(0, 500)}::text))
           where id = ${id}`,
      );
    },
    async setOutcome(id, outcome, notes) {
      await withService(sql, async (tx) => {
        const [v] = await tx<{ org_id: string; to_number: string }[]>`
          update callingagex.voice_calls
             set outcome = coalesce(outcome, '{}'::jsonb) || jsonb_build_object('result', ${outcome}::text, 'notes', ${notes?.slice(0, 500) ?? null}::text)
           where id = ${id} returning org_id, to_number`;
        // "Don't call me again" is honoured immediately, for every future campaign.
        if (v && outcome === 'do_not_call') {
          await tx`
            insert into callingagex.suppression_entries (org_id, phone_e164, reason, source, note)
            values (${v.org_id}, ${v.to_number}, 'opt_out', 'call', 'Asked not to be called again during a call')
            on conflict do nothing`;
          await tx`update callingagex.contacts set opted_out_at = coalesce(opted_out_at, now())
                   where org_id = ${v.org_id} and phone_e164 = ${v.to_number} and deleted_at is null`;
        }
      });
    },
    async streamEnded(id, reason, usage) {
      await withService(
        sql,
        (tx) => tx`
          update callingagex.voice_calls
             set outcome = coalesce(outcome, '{}'::jsonb) || jsonb_build_object('ended_by', ${reason.slice(0, 100)}::text),
                 usage = usage || ${tx.json({ ...usage })}
           where id = ${id}`,
      );
    },
  };
}
