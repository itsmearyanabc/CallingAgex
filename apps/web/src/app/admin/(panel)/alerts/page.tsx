'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertRow, type StaffAlert } from '@/components/staff-alerts';
import { Alert, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

export default function AdminAlertsPage() {
  const [history, setHistory] = useState(false);
  const [alerts, setAlerts] = useState<StaffAlert[]>();
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setAlerts(
        (
          await api<{ alerts: StaffAlert[] }>(
            `/admin/alerts${history ? '?include_resolved=true' : ''}`,
          )
        ).alerts,
      );
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [history]);
  useEffect(() => {
    void load();
  }, [load]);

  const acknowledge = async (id: string) => {
    try {
      await api(`/admin/alerts/${id}/acknowledge`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Alerts</h1>
          <p className="muted">
            Checked every 5 minutes. An alert closes itself when the problem is fixed. New and
            worsening alerts are also sent to Telegram when it is set up.
          </p>
        </div>
        <label className="check">
          <input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} />{' '}
          Show resolved
        </label>
      </div>
      <Alert kind="error">{error}</Alert>
      {!alerts ? <Spinner /> : null}
      {alerts?.length === 0 ? <div className="card muted">No open alerts. All clear.</div> : null}
      <div className="alert-strip">
        {alerts?.map((a) => (
          <AlertRow
            key={a.id}
            alert={a}
            actions={
              <div className="small muted" style={{ textAlign: 'right', minWidth: '11rem' }}>
                <div>Since {formatDate(a.first_seen)}</div>
                {a.resolved_at ? (
                  <div>Resolved {formatDate(a.resolved_at)}</div>
                ) : a.acknowledged_at ? (
                  <div>Seen by {a.acknowledged_by_email ?? 'staff'}</div>
                ) : (
                  <button className="btn secondary small" onClick={() => void acknowledge(a.id)}>
                    I&apos;m on it
                  </button>
                )}
              </div>
            }
          />
        ))}
      </div>
    </>
  );
}
