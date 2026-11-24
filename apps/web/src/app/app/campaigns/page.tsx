'use client';

import { can } from '@agex/shared/permissions';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useApp } from '@/components/app-context';
import {
  BLOCKED_REASON,
  CAMPAIGN_STATUS_COLOR,
  ProgressBar,
  type Progress,
} from '@/components/campaign-ui';
import { Alert, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Row {
  id: string;
  name: string;
  status: string;
  blocked_reason: string | null;
  agent_name: string;
  created_at: string;
  progress: Progress;
}

export default function CampaignsPage() {
  const { org } = useApp();
  const [rows, setRows] = useState<Row[]>();
  const [error, setError] = useState('');

  useEffect(() => {
    const load = () =>
      api<{ campaigns: Row[] }>(`/orgs/${org.id}/campaigns`)
        .then((d) => setRows(d.campaigns))
        .catch((err) => setError(errorMessage(err)));
    void load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [org.id]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Campaigns</h1>
          <p className="muted">
            Your agent calls a contact list, in small batches, inside your calling hours.
          </p>
        </div>
        {can(org.role, 'campaigns.manage') && org.status === 'active' ? (
          <Link className="btn" href="/app/campaigns/new">
            New campaign
          </Link>
        ) : null}
      </div>
      <Alert kind="error">{error}</Alert>
      {!rows ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <div className="card empty">No campaigns yet.</div>
      ) : (
        <div className="card">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Campaign</th>
                  <th>Status</th>
                  <th style={{ width: '35%' }}>Progress</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <Link href={`/app/campaigns/${c.id}`}>{c.name}</Link>
                      <div className="small muted">{c.agent_name}</div>
                    </td>
                    <td>
                      <span className={`badge ${CAMPAIGN_STATUS_COLOR[c.status] ?? ''}`}>
                        {c.status}
                      </span>
                      {c.blocked_reason && c.status === 'running' ? (
                        <div className="small muted">
                          {BLOCKED_REASON[c.blocked_reason] ?? c.blocked_reason}
                        </div>
                      ) : null}
                    </td>
                    <td>
                      {c.status === 'draft' ? (
                        <span className="muted small">Not launched</span>
                      ) : (
                        <ProgressBar progress={c.progress} />
                      )}
                    </td>
                    <td className="small muted">{formatDate(c.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}
