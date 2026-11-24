'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useStaff } from '@/components/admin-context';
import { Alert, Badge, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface VoiceAgent {
  id: string;
  external_agent_id: string;
  name: string | null;
  state: string | null;
  phone_number: string | null;
  last_synced_at: string | null;
  missing_since: string | null;
  unlinked_at: string | null;
  agent_name: string | null;
  agent_id: string | null;
  org_name: string | null;
  org_id: string | null;
}

export default function VoiceAgentsPage() {
  const staff = useStaff();
  const [agents, setAgents] = useState<VoiceAgent[]>();
  const [flags, setFlags] = useState<{
    dispatch_paused: boolean;
    dispatch_paused_reason: string | null;
  }>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      const [a, f] = await Promise.all([
        api<{ agents: VoiceAgent[] }>('/admin/provider-agents'),
        api<{ flags: { dispatch_paused: boolean; dispatch_paused_reason: string | null } }>(
          '/admin/platform-flags',
        ),
      ]);
      setAgents(a.agents);
      setFlags(f.flags);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Voice agents</h1>
          <p className="muted">
            Every agent in the voice provider account, and which customer agent it powers. Synced
            every 5 minutes.
          </p>
        </div>
        {staff.can('agents.setup') ? (
          <button
            className="btn secondary"
            onClick={async () => {
              try {
                await api('/admin/provider-agents/sync', { method: 'POST' });
                setNotice('Sync queued — refresh in a few seconds.');
              } catch (err) {
                setError(errorMessage(err));
              }
            }}
          >
            Sync now
          </button>
        ) : null}
      </div>
      <div className="stack" style={{ marginBottom: '1rem' }}>
        <Alert kind="error">{error}</Alert>
        <Alert kind="success">{notice}</Alert>
        {flags?.dispatch_paused ? (
          <Alert kind="error">
            All calling is paused platform-wide ({flags.dispatch_paused_reason}). Fix the cause
            (e.g. recharge the provider balance), then resume it below.
            {staff.can('orgs.suspend') ? (
              <div style={{ marginTop: '0.5rem' }}>
                <button
                  className="btn small"
                  onClick={async () => {
                    const reason = window.prompt(
                      'Why is it safe to resume calling? (recorded in the audit log)',
                    );
                    if (!reason || reason.trim().length < 5) return;
                    try {
                      await api('/admin/platform-flags/dispatch', {
                        method: 'POST',
                        body: { paused: false, reason: reason.trim() },
                      });
                      await load();
                    } catch (err) {
                      setError(errorMessage(err));
                    }
                  }}
                >
                  Resume calling
                </button>
              </div>
            ) : null}
          </Alert>
        ) : null}
      </div>
      <div className="card">
        {!agents ? (
          <Spinner />
        ) : agents.length === 0 ? (
          <div className="empty">
            No voice agents seen yet. Add the provider API key on the server, then sync.
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Studio agent</th>
                  <th>State</th>
                  <th>Used by</th>
                  <th>Caller number</th>
                  <th>Last synced</th>
                </tr>
              </thead>
              <tbody>
                {agents.map((a) => (
                  <tr key={a.id}>
                    <td>
                      {a.name ?? '—'}
                      <div className="mono small muted">{a.external_agent_id}</div>
                    </td>
                    <td>
                      {a.missing_since ? (
                        <Badge value="missing" />
                      ) : a.state ? (
                        <Badge value={a.state} />
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      {a.agent_id && !a.unlinked_at ? (
                        <>
                          {a.agent_name}
                          <div className="small">
                            <Link href={`/admin/orgs/${a.org_id}`}>{a.org_name}</Link>
                          </div>
                        </>
                      ) : (
                        <span className="muted">Unassigned</span>
                      )}
                    </td>
                    <td className="small">{a.phone_number ?? '—'}</td>
                    <td className="small muted">{formatDate(a.last_synced_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
