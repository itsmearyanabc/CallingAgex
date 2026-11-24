'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useApp } from '@/components/app-context';
import { Alert, formatDate, Spinner } from '@/components/ui';
import { api, downloadFile, errorMessage } from '@/lib/api';

interface Call {
  id: string;
  to_number: string;
  status: string;
  duration_seconds: number | null;
  billed_minutes: number;
  provider_created_at: string;
  summary: string | null;
  campaign_name: string | null;
  agent_name: string | null;
}

const duration = (s: number | null) =>
  s == null ? '—' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export default function CallsPage() {
  const { org } = useApp();
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [items, setItems] = useState<Call[]>();
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);

  const load = useCallback(
    async (after?: string | null) => {
      try {
        const params = new URLSearchParams();
        if (status) params.set('status', status);
        if (q.trim()) params.set('q', q.trim());
        if (after) params.set('cursor', after);
        const d = await api<{ items: Call[]; next_cursor: string | null }>(
          `/orgs/${org.id}/calls?${params}`,
        );
        setItems((prev) => (after ? [...(prev ?? []), ...d.items] : d.items));
        setCursor(d.next_cursor);
      } catch (err) {
        setError(errorMessage(err));
      }
    },
    [org.id, status, q],
  );
  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <>
      <div className="page-head">
        <h1>Calls</h1>
        <button
          className="btn secondary"
          disabled={exporting}
          onClick={async () => {
            setExporting(true);
            try {
              const params = new URLSearchParams();
              if (status) params.set('status', status);
              await downloadFile(`/orgs/${org.id}/calls/export?${params}`, 'calls.csv');
            } catch (err) {
              setError(errorMessage(err));
            } finally {
              setExporting(false);
            }
          }}
        >
          {exporting ? 'Preparing…' : 'Download CSV'}
        </button>
      </div>
      <Alert kind="error">{error}</Alert>
      <div className="card stack">
        <div className="row">
          <input
            placeholder="Search by number…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            style={{ flex: 1, minWidth: 200 }}
          />
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            style={{ width: 'auto' }}
          >
            <option value="">All results</option>
            <option value="answered">Answered</option>
            <option value="no_answer">No answer</option>
            <option value="busy">Busy</option>
            <option value="failed">Failed</option>
          </select>
        </div>
        {!items ? (
          <Spinner />
        ) : items.length === 0 ? (
          <div className="empty">No calls yet.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Number</th>
                  <th>Result</th>
                  <th>Duration</th>
                  <th>Campaign</th>
                  <th>Summary</th>
                </tr>
              </thead>
              <tbody>
                {items.map((c) => (
                  <tr key={c.id}>
                    <td className="small">
                      <Link href={`/app/calls/${c.id}`}>{formatDate(c.provider_created_at)}</Link>
                    </td>
                    <td className="mono small">{c.to_number}</td>
                    <td className="small">{c.status.replace('_', ' ')}</td>
                    <td className="small">
                      {duration(c.duration_seconds)}
                      {c.billed_minutes ? (
                        <div className="muted">{c.billed_minutes} min</div>
                      ) : null}
                    </td>
                    <td className="small">{c.campaign_name ?? '—'}</td>
                    <td className="small">{c.summary ? c.summary.slice(0, 120) : '—'}</td>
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
