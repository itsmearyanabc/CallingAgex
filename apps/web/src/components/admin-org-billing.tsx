'use client';

import { formatINR, formatMinutes } from '@agex/shared/money';
import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { useStaff } from './admin-context';
import { Alert, Badge, Field, formatDate, Spinner } from './ui';

interface Billing {
  wallet: {
    available_minutes: number;
    held_minutes: number;
    deficit_minutes: number;
    lifetime_credited_minutes: string;
    lifetime_used_minutes: string;
  };
  ledger: {
    id: string;
    created_at: string;
    entry_type: string;
    available_delta: number;
    available_after: number;
    reason: string | null;
    actor_email: string | null;
  }[];
  purchases: {
    id: string;
    status: string;
    minutes: number;
    total_paise: string;
    receipt_number: string | null;
    created_at: string;
  }[];
  open_requests: { id: string; plan_name: string; quote: { total_paise: number } }[];
}

function AdjustDialog({
  orgId,
  onClose,
  onDone,
}: {
  orgId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [direction, setDirection] = useState<'add' | 'remove'>('add');
  const [minutes, setMinutes] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // One key per dialog: a double-click or retry can never apply the adjustment twice.
  const [key] = useState(() => crypto.randomUUID());
  const n = Number(minutes);

  return (
    <div className="backdrop" role="dialog" aria-modal="true" aria-label="Adjust minutes">
      <form
        className="dialog stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          try {
            await api(`/admin/orgs/${orgId}/adjustments`, {
              method: 'POST',
              headers: { 'idempotency-key': key },
              body: { minutes: direction === 'add' ? n : -n, reason: reason.trim() },
            });
            onDone();
            onClose();
          } catch (err) {
            setError(errorMessage(err));
            setBusy(false);
          }
        }}
      >
        <h2>Adjust minutes</h2>
        <div className="row">
          <label className="check">
            <input
              type="radio"
              checked={direction === 'add'}
              onChange={() => setDirection('add')}
            />{' '}
            Add (free / bonus)
          </label>
          <label className="check">
            <input
              type="radio"
              checked={direction === 'remove'}
              onChange={() => setDirection('remove')}
            />{' '}
            Remove
          </label>
        </div>
        <Field label="Minutes">
          <input
            type="number"
            min={1}
            value={minutes}
            onChange={(e) => setMinutes(e.target.value)}
            required
            autoFocus
          />
        </Field>
        <Field label="Reason (shown on the customer’s statement)" hint="At least 5 characters">
          <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Alert kind="error">{error}</Alert>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn" disabled={busy || !(n > 0) || reason.trim().length < 5}>
            {busy
              ? 'Saving…'
              : direction === 'add'
                ? `Add ${n > 0 ? n : ''} minutes`
                : `Remove ${n > 0 ? n : ''} minutes`}
          </button>
        </div>
      </form>
    </div>
  );
}

export function AdminOrgBilling({ orgId }: { orgId: string }) {
  const staff = useStaff();
  const [data, setData] = useState<Billing>();
  const [error, setError] = useState('');
  const [adjusting, setAdjusting] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api<Billing>(`/admin/orgs/${orgId}/billing`));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [orgId]);
  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <Alert kind="error">{error}</Alert>;
  if (!data) return <Spinner />;
  const w = data.wallet;

  return (
    <div className="card stack">
      <div className="row between">
        <h2 style={{ margin: 0 }}>Minutes & billing</h2>
        {staff.can('purchases.confirm') ? (
          <button className="btn secondary small" onClick={() => setAdjusting(true)}>
            Adjust minutes
          </button>
        ) : null}
      </div>
      {w.deficit_minutes > 0 ? (
        <Alert kind="error">Overrun: {formatMinutes(w.deficit_minutes)} minutes unpaid.</Alert>
      ) : null}
      <dl className="details">
        <dt>Available</dt>
        <dd>
          <strong>{formatMinutes(w.available_minutes)}</strong> min
        </dd>
        <dt>Reserved</dt>
        <dd>{formatMinutes(w.held_minutes)} min</dd>
        <dt>Bought / used (lifetime)</dt>
        <dd>
          {formatMinutes(w.lifetime_credited_minutes)} / {formatMinutes(w.lifetime_used_minutes)}{' '}
          min
        </dd>
        <dt>Open requests</dt>
        <dd>
          {data.open_requests.length
            ? data.open_requests
                .map((r) => `${r.plan_name} (${formatINR(r.quote.total_paise)})`)
                .join(', ')
            : '—'}
        </dd>
      </dl>
      {data.purchases.length ? (
        <>
          <h3>Purchases</h3>
          <div className="table-wrap">
            <table>
              <tbody>
                {data.purchases.map((p) => (
                  <tr key={p.id}>
                    <td className="small">{formatDate(p.created_at)}</td>
                    <td className="mono small">{p.receipt_number ?? '—'}</td>
                    <td>{formatMinutes(p.minutes)} min</td>
                    <td>{formatINR(p.total_paise)}</td>
                    <td>
                      <Badge value={p.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
      {data.ledger.length ? (
        <>
          <h3>Recent minutes activity</h3>
          <div className="table-wrap">
            <table>
              <tbody>
                {data.ledger.slice(0, 15).map((l) => (
                  <tr key={l.id}>
                    <td className="small">{formatDate(l.created_at)}</td>
                    <td className="mono small">{l.entry_type}</td>
                    <td style={{ textAlign: 'right' }}>
                      {l.available_delta > 0 ? '+' : ''}
                      {formatMinutes(l.available_delta)}
                    </td>
                    <td style={{ textAlign: 'right' }} className="muted">
                      → {formatMinutes(l.available_after)}
                    </td>
                    <td className="small muted">
                      {l.reason}
                      {l.actor_email ? ` (${l.actor_email})` : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
      {adjusting ? (
        <AdjustDialog orgId={orgId} onClose={() => setAdjusting(false)} onDone={load} />
      ) : null}
    </div>
  );
}
