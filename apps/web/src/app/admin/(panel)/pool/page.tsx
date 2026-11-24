'use client';

import { formatINR, formatMinutes } from '@agex/shared/money';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useStaff } from '@/components/admin-context';
import { Alert, Field, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface PoolStatus {
  last_entry: { balance_minutes: number; recorded_at: string } | null;
  used_since_entry: number;
  estimate_minutes: number | null;
  liability_minutes: number;
  liability_paise: number;
  coverage: number | null;
  burn_per_day: number;
  days_left: number | null;
}

interface Entry {
  id: string;
  balance_minutes: number;
  note: string | null;
  recorded_at: string;
  recorded_by_email: string | null;
}

export default function AdminPoolPage() {
  const staff = useStaff();
  const [status, setStatus] = useState<PoolStatus>();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [balance, setBalance] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await api<{ status: PoolStatus; entries: Entry[] }>('/admin/pool');
      setStatus(d.status);
      setEntries(d.entries);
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
    setSaved(false);
    try {
      await api('/admin/pool/entries', {
        method: 'POST',
        body: { balance_minutes: Number(balance), note: note || undefined },
      });
      setBalance('');
      setNote('');
      setSaved(true);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const coverageClass =
    status?.coverage == null ? '' : status.coverage < 1.2 ? 'delta-down' : 'delta-up';

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Provider &amp; pool</h1>
          <p className="muted">
            Our minutes with the voice provider, against the minutes customers have paid for but not
            used yet. Keep coverage at 1.2× or more.
          </p>
        </div>
      </div>
      <Alert kind="error">{error}</Alert>
      {!status ? <Spinner /> : null}
      {status ? (
        <div className="cards">
          <div className="card kpi">
            <div className="label">Estimated pool</div>
            <div className="value">
              {status.estimate_minutes == null ? '—' : formatMinutes(status.estimate_minutes)}
            </div>
            <div className="small muted">
              {status.last_entry
                ? `${formatMinutes(status.last_entry.balance_minutes)} on ${formatDate(status.last_entry.recorded_at)} − ${formatMinutes(status.used_since_entry)} used since`
                : 'No balance recorded yet'}
            </div>
          </div>
          <div className="card kpi">
            <div className="label">Owed to customers</div>
            <div className="value">{formatMinutes(status.liability_minutes)}</div>
            <div className="small muted">
              {formatINR(status.liability_paise)} of prepaid service
            </div>
          </div>
          <div className="card kpi">
            <div className="label">Coverage</div>
            <div className={`value ${coverageClass}`}>
              {status.coverage == null ? '—' : `${status.coverage.toFixed(2)}×`}
            </div>
            <div className="small muted">Alert below 1.2×, critical below 1.0×</div>
          </div>
          <div className="card kpi">
            <div className="label">Burn rate</div>
            <div className="value">{status.burn_per_day} / day</div>
            <div className="small muted">
              {status.days_left == null ? '7-day average' : `about ${status.days_left} days left`}
            </div>
          </div>
        </div>
      ) : null}

      {staff.can('pool.manage') ? (
        <form className="card stack" onSubmit={submit} style={{ maxWidth: 560 }}>
          <h2>Record the current balance</h2>
          <p className="small muted" style={{ margin: 0 }}>
            Copy the remaining minutes from the provider&apos;s console. Do this after every top-up
            and at least weekly; the estimate drifts between entries.
          </p>
          <Field label="Remaining minutes">
            <input
              type="number"
              min={0}
              step={1}
              value={balance}
              onChange={(e) => setBalance(e.target.value)}
              required
            />
          </Field>
          <Field label="Note (optional)">
            <input
              value={note}
              maxLength={500}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Topped up 10,000 minutes"
            />
          </Field>
          {saved ? <Alert kind="success">Balance recorded.</Alert> : null}
          <div className="row">
            <button className="btn" disabled={busy || balance === ''}>
              {busy ? 'Saving…' : 'Record balance'}
            </button>
          </div>
        </form>
      ) : null}

      <div className="card">
        <h2>Balance history</h2>
        {entries.length === 0 ? (
          <p className="muted">Nothing recorded yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Balance</th>
                  <th>Note</th>
                  <th>By</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => (
                  <tr key={e.id}>
                    <td>{formatDate(e.recorded_at)}</td>
                    <td>{formatMinutes(e.balance_minutes)}</td>
                    <td>{e.note ?? '—'}</td>
                    <td>{e.recorded_by_email ?? '—'}</td>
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
