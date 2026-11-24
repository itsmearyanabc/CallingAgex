'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { Alert, Badge, formatDate, Spinner } from './ui';

export interface AuditItem {
  id: string;
  occurred_at: string;
  actor_type: string;
  actor_email: string | null;
  org_name?: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  reason: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

function Changes({ item }: { item: AuditItem }) {
  const keys = Object.keys({ ...(item.before ?? {}), ...(item.after ?? {}) });
  if (keys.length === 0) return null;
  return (
    <div className="small mono" style={{ marginTop: '0.25rem' }}>
      {keys.map((key) => (
        <div key={key}>
          {key}: {JSON.stringify(item.before?.[key] ?? null)} →{' '}
          {JSON.stringify(item.after?.[key] ?? null)}
        </div>
      ))}
    </div>
  );
}

/** Paginated audit log table; `basePath` is an API path that supports ?cursor=. */
export function AuditTable({ basePath, showOrg }: { basePath: string; showOrg?: boolean }) {
  const [items, setItems] = useState<AuditItem[]>();
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (after?: string | null) => {
      setBusy(true);
      try {
        const sep = basePath.includes('?') ? '&' : '?';
        const data = await api<{ items: AuditItem[]; next_cursor: string | null }>(
          `${basePath}${after ? `${sep}cursor=${after}` : ''}`,
        );
        setItems((prev) => (after ? [...(prev ?? []), ...data.items] : data.items));
        setCursor(data.next_cursor);
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setBusy(false);
      }
    },
    [basePath],
  );

  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <Alert kind="error">{error}</Alert>;
  if (!items) return <Spinner />;
  if (items.length === 0) return <div className="empty">No activity yet.</div>;

  return (
    <>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Who</th>
              {showOrg ? <th>Organization</th> : null}
              <th>What</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id}>
                <td className="small" style={{ whiteSpace: 'nowrap' }}>
                  {formatDate(item.occurred_at)}
                </td>
                <td className="small">
                  {item.actor_email ?? '—'}{' '}
                  {item.actor_type !== 'customer' ? <Badge value={item.actor_type} /> : null}
                </td>
                {showOrg ? <td className="small">{item.org_name ?? '—'}</td> : null}
                <td>
                  <span className="mono">{item.action}</span>
                  {item.reason ? <div className="small muted">Reason: {item.reason}</div> : null}
                  <Changes item={item} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {cursor ? (
        <div style={{ marginTop: '1rem' }}>
          <button className="btn secondary" disabled={busy} onClick={() => void load(cursor)}>
            {busy ? 'Loading…' : 'Load more'}
          </button>
        </div>
      ) : null}
    </>
  );
}
