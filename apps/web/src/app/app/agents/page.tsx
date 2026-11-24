'use client';

import { USE_CASE_LABELS, type AgentConfig } from '@agex/shared/agents';
import { can } from '@agex/shared/permissions';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AGENT_STATUS } from '@/components/agent-builder';
import { useApp } from '@/components/app-context';
import { Alert, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface AgentRow {
  id: string;
  display_name: string;
  status: string;
  paused_reason: string | null;
  config: AgentConfig;
  pending_status: string | null;
  phone_number: string | null;
}

export default function AgentsPage() {
  const { org } = useApp();
  const [agents, setAgents] = useState<AgentRow[]>();
  const [limit, setLimit] = useState<number | null>(null);
  const [error, setError] = useState('');
  const canManage = can(org.role, 'agents.manage') && org.status === 'active';

  useEffect(() => {
    api<{ agents: AgentRow[]; limit: number | null }>(`/orgs/${org.id}/agents`)
      .then((d) => {
        setAgents(d.agents);
        setLimit(d.limit);
      })
      .catch((err) => setError(errorMessage(err)));
  }, [org.id]);

  if (error) return <Alert kind="error">{error}</Alert>;
  if (!agents) return <Spinner />;
  const atLimit = limit !== null && agents.length >= limit;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>AI agents</h1>
          <p className="muted">
            Build your agent here; our team sets it up and makes it live.{' '}
            {limit !== null ? `Your plan allows ${limit} agent${limit === 1 ? '' : 's'}.` : ''}
          </p>
        </div>
        {canManage ? (
          atLimit ? (
            <Link className="btn secondary" href="/app/billing">
              Upgrade for more agents
            </Link>
          ) : (
            <Link className="btn" href="/app/agents/new">
              New agent
            </Link>
          )
        ) : null}
      </div>
      {agents.length === 0 ? (
        <div className="card empty">
          <p>No agents yet.</p>
          {canManage ? (
            <Link className="btn" href="/app/agents/new">
              Create your first agent
            </Link>
          ) : null}
        </div>
      ) : (
        <div className="cards">
          {agents.map((a) => {
            const status = AGENT_STATUS[a.status] ?? AGENT_STATUS.draft!;
            const needsInput = a.pending_status === 'changes_requested';
            return (
              <Link
                key={a.id}
                href={`/app/agents/${a.id}`}
                className="card stack"
                style={{ color: 'inherit', textDecoration: 'none' }}
              >
                <div className="row between">
                  <h3 style={{ margin: 0 }}>{a.display_name}</h3>
                  <span className={`badge ${needsInput ? 'red' : status.color}`}>
                    {needsInput ? 'Needs your input' : status.label}
                  </span>
                </div>
                <div className="small muted">
                  {USE_CASE_LABELS[a.config.use_case] ?? a.config.use_case} · {a.config.language} ·{' '}
                  {a.config.voice_gender} voice
                </div>
                <div className="small">
                  {a.phone_number ? `Calls from ${a.phone_number}` : status.help}
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </>
  );
}
