'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useStaff } from '@/components/admin-context';
import { Alert, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Row {
  id: string;
  org_id: string | null;
  org_name: string | null;
  email: string;
  subject: string;
  message: string;
  page_url: string | null;
  status: 'open' | 'waiting' | 'closed';
  staff_notes: string | null;
  created_at: string;
  updated_at: string;
  assignee_email: string | null;
}

const TABS = [
  { value: 'open', label: 'Open' },
  { value: 'waiting', label: 'Waiting on customer' },
  { value: 'closed', label: 'Closed' },
] as const;

function RequestCard({
  row,
  canEdit,
  onChanged,
}: {
  row: Row;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const [notes, setNotes] = useState(row.staff_notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const update = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError('');
    try {
      await api(`/admin/support/${row.id}`, { method: 'PATCH', body });
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card stack">
      <div className="row between" style={{ alignItems: 'flex-start' }}>
        <div>
          <strong>{row.subject}</strong>
          <div className="small muted">
            {row.email}
            {row.org_id ? (
              <>
                {' · '}
                <Link href={`/admin/orgs/${row.org_id}`}>{row.org_name}</Link>
              </>
            ) : null}
            {' · '}
            {formatDate(row.created_at)}
            {row.page_url ? ` · from ${row.page_url}` : ''}
          </div>
        </div>
        <span className="small muted">
          {row.assignee_email ? `Assigned to ${row.assignee_email}` : 'Unassigned'}
        </span>
      </div>
      <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{row.message}</p>
      <div className="small">
        <a href={`mailto:${row.email}?subject=${encodeURIComponent(`Re: ${row.subject}`)}`}>
          Reply by email
        </a>
      </div>
      {canEdit ? (
        <>
          <label className="field">
            <span>Internal notes (never shown to the customer)</span>
            <textarea
              rows={2}
              value={notes}
              maxLength={5000}
              onChange={(e) => setNotes(e.target.value)}
            />
          </label>
          <Alert kind="error">{error}</Alert>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {notes !== (row.staff_notes ?? '') ? (
              <button
                className="btn small"
                disabled={busy}
                onClick={() => void update({ staff_notes: notes || null })}
              >
                Save notes
              </button>
            ) : null}
            {!row.assignee_email ? (
              <button
                className="btn secondary small"
                disabled={busy}
                onClick={() => void update({ assign_to_me: true })}
              >
                Assign to me
              </button>
            ) : null}
            {TABS.filter((t) => t.value !== row.status).map((t) => (
              <button
                key={t.value}
                className="btn secondary small"
                disabled={busy}
                onClick={() => void update({ status: t.value, staff_notes: notes || null })}
              >
                Move to {t.label.toLowerCase()}
              </button>
            ))}
          </div>
        </>
      ) : row.staff_notes ? (
        <div className="small muted">Notes: {row.staff_notes}</div>
      ) : null}
    </div>
  );
}

export default function AdminSupportPage() {
  const staff = useStaff();
  const [status, setStatus] = useState<Row['status']>('open');
  const [rows, setRows] = useState<Row[]>();
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setRows((await api<{ requests: Row[] }>(`/admin/support?status=${status}`)).requests);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [status]);
  useEffect(() => {
    setRows(undefined);
    void load();
  }, [load]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Support inbox</h1>
          <p className="muted">Messages customers send from the Help button. Reply by email.</p>
        </div>
      </div>
      <div className="row" style={{ gap: '0.35rem', marginBottom: '1rem' }}>
        {TABS.map((t) => (
          <button
            key={t.value}
            className={`btn small ${status === t.value ? '' : 'secondary'}`}
            onClick={() => setStatus(t.value)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <Alert kind="error">{error}</Alert>
      {!rows ? <Spinner /> : null}
      {rows?.length === 0 ? <div className="card muted">Nothing here.</div> : null}
      <div className="stack">
        {rows?.map((r) => (
          <RequestCard
            key={`${r.id}-${r.updated_at}`}
            row={r}
            canEdit={staff.can('users.support')}
            onChanged={() => void load()}
          />
        ))}
      </div>
    </>
  );
}
