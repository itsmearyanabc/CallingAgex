'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface SystemView {
  lanes: {
    provider_agent_id: string;
    agent_name: string | null;
    org_name: string;
    state: string | null;
    next_action_at: string;
    consecutive_errors: number;
    chunk_status: string | null;
    numbers_count: number | null;
    provider_dispatched: number | null;
    campaign_name: string | null;
  }[];
  flags: { dispatch_paused: boolean; dispatch_paused_reason: string | null };
  worker: { worker_id: string; last_beat_at: string; version: string } | null;
  provider_requests_15m: { total: number; failed: number };
  calls_in_review: number;
}

export default function AdminSystemPage() {
  const [data, setData] = useState<SystemView>();
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setData(await api<SystemView>('/admin/system'));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 15_000);
    return () => clearInterval(t);
  }, [load]);

  if (!data) return error ? <Alert kind="error">{error}</Alert> : <Spinner />;
  const workerAge = data.worker
    ? (Date.now() - new Date(data.worker.last_beat_at).getTime()) / 1000
    : null;
  const workerOk = workerAge !== null && workerAge < 120;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>System</h1>
          <p className="muted">Live state of the calling engine. Refreshes every 15 seconds.</p>
        </div>
      </div>
      <div className="stack" style={{ marginBottom: '1rem' }}>
        {data.flags.dispatch_paused ? (
          <Alert kind="error">
            All calling is paused ({data.flags.dispatch_paused_reason}). Resume it from{' '}
            <Link href="/admin/voice-agents">Voice agents</Link>.
          </Alert>
        ) : null}
        {!workerOk ? (
          <Alert kind="error">
            The background worker is not reporting. Calls are not being placed.
          </Alert>
        ) : null}
      </div>
      <div className="cards">
        <div className="card kpi">
          <div className="label">Worker</div>
          <div className="value">{workerOk ? 'OK' : 'Down'}</div>
          <div className="small muted">
            {data.worker
              ? `last seen ${Math.round(workerAge!)}s ago · ${data.worker.version}`
              : 'never seen'}
          </div>
        </div>
        <div className="card kpi">
          <div className="label">Provider requests (15 min)</div>
          <div className="value">{data.provider_requests_15m.total}</div>
          <div className="small muted">{data.provider_requests_15m.failed} failed</div>
        </div>
        <div className="card kpi">
          <div className="label">Calls needing review</div>
          <div className="value">
            <Link href="/admin/calls">{data.calls_in_review}</Link>
          </div>
        </div>
      </div>
      <div className="card">
        <h2>Agent lanes</h2>
        {data.lanes.length === 0 ? (
          <div className="empty">No campaigns have run yet.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>Current batch</th>
                  <th>Next step</th>
                  <th>Errors</th>
                </tr>
              </thead>
              <tbody>
                {data.lanes.map((l) => (
                  <tr key={l.provider_agent_id}>
                    <td>
                      {l.agent_name ?? '—'} {l.state ? <Badge value={l.state} /> : null}
                      <div className="small muted">{l.org_name}</div>
                    </td>
                    <td className="small">
                      {l.chunk_status ? (
                        <>
                          {l.campaign_name}: {l.chunk_status.replace('_', ' ')} ·{' '}
                          {l.provider_dispatched ?? 0}/{l.numbers_count}
                        </>
                      ) : (
                        <span className="muted">idle</span>
                      )}
                    </td>
                    <td className="small">{formatDate(l.next_action_at)}</td>
                    <td>
                      {l.consecutive_errors ? (
                        <span style={{ color: 'var(--danger)' }}>{l.consecutive_errors}</span>
                      ) : (
                        0
                      )}
                    </td>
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
