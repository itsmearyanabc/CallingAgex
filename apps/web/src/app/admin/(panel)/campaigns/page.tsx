'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useStaff } from '@/components/admin-context';
import { BLOCKED_REASON, CAMPAIGN_STATUS_COLOR } from '@/components/campaign-ui';
import { Alert, ConfirmDialog, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Row {
  id: string;
  name: string;
  status: string;
  blocked_reason: string | null;
  purpose: string;
  org_name: string;
  org_id: string;
  agent_name: string;
  recipients: number;
  remaining: number;
  minutes_used: number;
  started_at: string | null;
}

export default function AdminCampaignsPage() {
  const staff = useStaff();
  const [all, setAll] = useState(false);
  const [rows, setRows] = useState<Row[]>();
  const [stopping, setStopping] = useState<Row | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setRows(
        (await api<{ campaigns: Row[] }>(`/admin/campaigns${all ? '?status=all' : ''}`)).campaigns,
      );
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [all]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Campaigns</h1>
          <p className="muted">
            Every customer campaign. Stop one immediately if it receives complaints.
          </p>
        </div>
        <label className="check">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show
          finished too
        </label>
      </div>
      <Alert kind="error">{error}</Alert>
      <div className="card">
        {!rows ? (
          <Spinner />
        ) : rows.length === 0 ? (
          <div className="empty">No active campaigns.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Campaign</th>
                  <th>Status</th>
                  <th>Progress</th>
                  <th>Minutes</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td>
                      {c.name} <span className="badge">{c.purpose}</span>
                      <div className="small">
                        <Link href={`/admin/orgs/${c.org_id}`}>{c.org_name}</Link> · {c.agent_name}
                      </div>
                    </td>
                    <td>
                      <span className={`badge ${CAMPAIGN_STATUS_COLOR[c.status] ?? ''}`}>
                        {c.status}
                      </span>
                      {c.blocked_reason ? (
                        <div className="small muted">
                          {BLOCKED_REASON[c.blocked_reason] ?? c.blocked_reason}
                        </div>
                      ) : null}
                    </td>
                    <td className="small">
                      {c.recipients - c.remaining} / {c.recipients}
                      <div className="muted">since {formatDate(c.started_at)}</div>
                    </td>
                    <td>{c.minutes_used}</td>
                    <td style={{ textAlign: 'right' }}>
                      {staff.can('orgs.suspend') &&
                      ['running', 'scheduled', 'paused'].includes(c.status) ? (
                        <button className="btn danger small" onClick={() => setStopping(c)}>
                          Stop
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {stopping ? (
        <ConfirmDialog
          title={`Stop “${stopping.name}”?`}
          message={`${stopping.org_name} will see that Calling Agex stopped it, with your reason.`}
          confirmLabel="Stop campaign"
          danger
          requireReason
          onClose={() => setStopping(null)}
          onConfirm={async (reason) => {
            await api(`/admin/campaigns/${stopping.id}/stop`, { method: 'POST', body: { reason } });
            await load();
          }}
        />
      ) : null}
    </>
  );
}
