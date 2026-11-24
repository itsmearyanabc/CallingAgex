'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface OrgRow {
  id: string;
  name: string;
  slug: string;
  type: string;
  status: string;
  industry: string | null;
  gstin: string | null;
  member_count: number;
  owner_email: string | null;
  created_at: string;
}

export default function AdminOrgsPage() {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [items, setItems] = useState<OrgRow[]>();
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(
    async (after?: string | null) => {
      try {
        const params = new URLSearchParams();
        if (q.trim()) params.set('q', q.trim());
        if (status) params.set('status', status);
        if (after) params.set('cursor', after);
        const data = await api<{ items: OrgRow[]; next_cursor: string | null }>(
          `/admin/orgs?${params}`,
        );
        setItems((prev) => (after ? [...(prev ?? []), ...data.items] : data.items));
        setCursor(data.next_cursor);
      } catch (err) {
        setError(errorMessage(err));
      }
    },
    [q, status],
  );

  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <>
      <div className="page-head">
        <h1>Organizations</h1>
      </div>
      <div className="card stack">
        <div className="row">
          <input
            placeholder="Search name, slug, GSTIN or member email…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            style={{ flex: 1, minWidth: 220 }}
          />
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            style={{ width: 'auto' }}
          >
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
            <option value="closed">Closed</option>
          </select>
        </div>
        <Alert kind="error">{error}</Alert>
        {!items ? (
          <Spinner />
        ) : items.length === 0 ? (
          <div className="empty">No organizations found.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Organization</th>
                  <th>Owner</th>
                  <th>Members</th>
                  <th>Status</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {items.map((o) => (
                  <tr key={o.id}>
                    <td>
                      <Link href={`/admin/orgs/${o.id}`}>{o.name}</Link>
                      <div className="small muted">{o.industry ?? o.slug}</div>
                    </td>
                    <td className="small">{o.owner_email ?? '—'}</td>
                    <td>{o.member_count}</td>
                    <td>
                      <Badge value={o.status} />
                    </td>
                    <td className="small muted">{formatDate(o.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {cursor ? (
          <div>
            <button className="btn secondary" onClick={() => void load(cursor)}>
              Load more
            </button>
          </div>
        ) : null}
      </div>
    </>
  );
}
