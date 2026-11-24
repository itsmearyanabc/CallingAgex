'use client';

import { formatINR, formatMinutes } from '@agex/shared/money';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useStaff } from '@/components/admin-context';
import { Alert, ConfirmDialog, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Row {
  id: string;
  org_id: string;
  org_name: string;
  status: string;
  minutes: number;
  total_paise: string;
  gateway_order_id: string | null;
  gateway_payment_id: string | null;
  method: string | null;
  last_error: string | null;
  created_at: string;
  paid_at: string | null;
  refunded_at: string | null;
  receipt_number: string | null;
  plan_name: string | null;
}

const FILTERS = [
  ['', 'Recent'],
  ['review', 'Needs review'],
  ['paid', 'Paid'],
  ['created', 'Started, not paid'],
  ['refunded', 'Refunded'],
  ['expired', 'Abandoned'],
] as const;

const COLOR: Record<string, string> = {
  paid: 'green',
  review: 'red',
  refunded: 'amber',
  created: '',
  expired: '',
  failed: 'red',
};

export default function AdminPaymentsPage() {
  const staff = useStaff();
  const [filter, setFilter] = useState('');
  const [rows, setRows] = useState<Row[]>();
  const [enabled, setEnabled] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [refunding, setRefunding] = useState<Row | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await api<{ payments: Row[]; enabled: boolean }>(
        `/admin/payments${filter ? `?status=${filter}` : ''}`,
      );
      setRows(d.payments);
      setEnabled(d.enabled);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [filter]);
  useEffect(() => {
    setRows(undefined);
    void load();
  }, [load]);

  const recheck = async (r: Row) => {
    setError('');
    setNotice('');
    try {
      const res = await api<{ status: string }>(`/admin/payments/${r.id}/recheck`, {
        method: 'POST',
      });
      setNotice(
        res.status === 'paid'
          ? 'Razorpay confirms it was paid: minutes are credited.'
          : res.status === 'review'
            ? 'Paid, but it needs review (see the note on the row).'
            : 'Razorpay shows no completed payment for this checkout.',
      );
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Online payments</h1>
          <p className="muted">
            Razorpay checkouts. Paid ones become confirmed purchases with a GST receipt
            automatically.
          </p>
        </div>
      </div>
      {!enabled ? (
        <Alert kind="info">
          Online payment is not switched on (Razorpay keys are not set on the server). Customers pay
          by bank transfer or UPI.
        </Alert>
      ) : null}
      <div className="row" style={{ gap: '0.35rem', flexWrap: 'wrap', margin: '1rem 0' }}>
        {FILTERS.map(([value, label]) => (
          <button
            key={value || 'recent'}
            className={`btn small ${filter === value ? '' : 'secondary'}`}
            onClick={() => setFilter(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <Alert kind="error">{error}</Alert>
      {notice ? <Alert kind="success">{notice}</Alert> : null}
      {!rows ? <Spinner /> : null}
      {rows?.length === 0 ? <div className="card muted">Nothing here.</div> : null}
      {rows?.length ? (
        <div className="card">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Started</th>
                  <th>Organization</th>
                  <th>Plan</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th>Receipt / payment</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="small">{formatDate(r.created_at)}</td>
                    <td>
                      <Link href={`/admin/orgs/${r.org_id}`}>{r.org_name}</Link>
                    </td>
                    <td className="small">
                      {r.plan_name} · {formatMinutes(r.minutes)} min
                    </td>
                    <td>{formatINR(r.total_paise)}</td>
                    <td>
                      <span className={`badge ${COLOR[r.status] ?? ''}`}>{r.status}</span>
                      {r.last_error ? <div className="small delta-down">{r.last_error}</div> : null}
                    </td>
                    <td className="small mono">
                      {r.receipt_number ?? '—'}
                      <div className="muted">
                        {r.gateway_payment_id ?? r.gateway_order_id ?? ''}
                        {r.method ? ` · ${r.method}` : ''}
                      </div>
                    </td>
                    <td>
                      <div className="row" style={{ gap: '0.3rem', flexWrap: 'wrap' }}>
                        {['created', 'review', 'expired'].includes(r.status) &&
                        staff.can('purchases.record') &&
                        r.gateway_order_id ? (
                          <button className="btn secondary small" onClick={() => void recheck(r)}>
                            Re-check
                          </button>
                        ) : null}
                        {r.status === 'paid' && staff.can('purchases.confirm') ? (
                          <button className="btn secondary small" onClick={() => setRefunding(r)}>
                            Refund
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
      {refunding ? (
        <ConfirmDialog
          title={`Refund ${formatINR(refunding.total_paise)} to ${refunding.org_name}?`}
          message={`This removes the ${formatMinutes(refunding.minutes)} minutes and refunds the full amount through Razorpay. It only works if none of these minutes were used; for partly used purchases, adjust minutes and refund in the Razorpay dashboard. Issue a GST credit note with your CA.`}
          confirmLabel="Refund"
          danger
          requireReason
          onClose={() => setRefunding(null)}
          onConfirm={async (reason) => {
            await api(`/admin/payments/${refunding.id}/refund`, {
              method: 'POST',
              body: { reason },
            });
            setNotice('Refunded. Razorpay returns the money in 5–7 working days.');
            await load();
          }}
        />
      ) : null}
    </>
  );
}
