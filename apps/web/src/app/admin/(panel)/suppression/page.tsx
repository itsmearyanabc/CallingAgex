'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useStaff } from '@/components/admin-context';
import { Alert, Field, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Entry {
  id: string;
  phone_e164: string;
  reason: string;
  source: string;
  note: string | null;
  created_at: string;
}

const REASONS = [
  ['complaint', 'Complaint'],
  ['dnd_request', 'Asked not to be called'],
  ['legal', 'Legal / regulator'],
  ['manual', 'Other'],
] as const;

export default function AdminSuppressionPage() {
  const staff = useStaff();
  const [entries, setEntries] = useState<Entry[]>();
  const [phone, setPhone] = useState('');
  const [reason, setReason] = useState<string>('complaint');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');

  const load = useCallback(async () => {
    try {
      setEntries((await api<{ entries: Entry[] }>('/admin/suppression')).entries);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/admin/suppression', {
        method: 'POST',
        body: { phone, reason, note: note || undefined },
      });
      setPhone('');
      setNote('');
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const digits = q.replace(/\D/g, '');
  const shown = (entries ?? []).filter((e) => !digits || e.phone_e164.includes(digits));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Platform do-not-call list</h1>
          <p className="muted">
            Numbers here are never called by any customer. Checked before every batch.
          </p>
        </div>
      </div>
      <Alert kind="error">{error}</Alert>
      {staff.can('orgs.suspend') ? (
        <form className="card stack" onSubmit={submit} style={{ maxWidth: 560 }}>
          <h2>Add a number</h2>
          <Field label="Phone number">
            <input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="98765 43210"
              required
            />
          </Field>
          <Field label="Reason">
            <select value={reason} onChange={(e) => setReason(e.target.value)}>
              {REASONS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Note (optional)">
            <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <div className="row">
            <button className="btn" disabled={busy || !phone.trim()}>
              {busy ? 'Adding…' : 'Add to list'}
            </button>
          </div>
        </form>
      ) : null}
      <div className="card stack">
        <div className="row between">
          <h2>Numbers ({entries?.length ?? 0})</h2>
          <input placeholder="Search number…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {!entries ? <Spinner /> : null}
        {entries && shown.length === 0 ? <p className="muted">No numbers.</p> : null}
        {shown.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Number</th>
                  <th>Reason</th>
                  <th>Note</th>
                  <th>Added</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((e) => (
                  <tr key={e.id}>
                    <td>{e.phone_e164}</td>
                    <td>{REASONS.find(([v]) => v === e.reason)?.[1] ?? e.reason}</td>
                    <td>{e.note ?? '—'}</td>
                    <td>{formatDate(e.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </>
  );
}
