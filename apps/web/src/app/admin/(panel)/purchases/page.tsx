'use client';

import { formatINR, formatMinutes, quote } from '@agex/shared/money';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useStaff } from '@/components/admin-context';
import { Alert, Badge, ConfirmDialog, Field, formatDate, Spinner } from '@/components/ui';
import { api, downloadFile, errorMessage } from '@/lib/api';

type Tab = 'requests' | 'pending' | 'confirmed' | 'void';

interface RequestRow {
  id: string;
  org_id: string;
  org_name: string;
  plan_id: string;
  plan_name: string;
  quote: { minutes: number; total_paise: number };
  note: string | null;
  created_at: string;
  requested_by_email: string | null;
}
interface PurchaseRow {
  id: string;
  org_id: string;
  org_name: string;
  status: string;
  minutes: number;
  total_paise: string;
  payment_method: string;
  payment_reference: string | null;
  paid_at: string | null;
  receipt_number: string | null;
  created_at: string;
  confirmed_at: string | null;
  void_reason: string | null;
  plan_name: string | null;
  recorded_by_email: string | null;
  confirmed_by_email: string | null;
}
interface Plan {
  id: string;
  name: string;
  minutes: number;
  rate_paise: number;
  total_paise: number;
  is_active: boolean;
}
interface OrgOption {
  id: string;
  name: string;
}

const METHODS = [
  ['upi', 'UPI'],
  ['bank_transfer', 'Bank transfer (NEFT/IMPS/RTGS)'],
  ['cheque', 'Cheque'],
  ['cash', 'Cash'],
  ['other', 'Other'],
] as const;

function RecordDialog({
  from,
  plans,
  onClose,
  onSaved,
}: {
  from: RequestRow | null;
  plans: Plan[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [orgQuery, setOrgQuery] = useState('');
  const [orgs, setOrgs] = useState<OrgOption[]>([]);
  const [orgId, setOrgId] = useState(from?.org_id ?? '');
  const [planId, setPlanId] = useState(from?.plan_id ?? plans.find((p) => p.is_active)?.id ?? '');
  const [custom, setCustom] = useState(false);
  const [minutes, setMinutes] = useState('1000');
  const [rate, setRate] = useState('5');
  const [method, setMethod] = useState<(typeof METHODS)[number][0]>('upi');
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState(new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (from) return;
    const t = setTimeout(async () => {
      const params = new URLSearchParams({ limit: '20' });
      if (orgQuery.trim()) params.set('q', orgQuery.trim());
      const res = await api<{ items: OrgOption[] }>(`/admin/orgs?${params}`).catch(() => ({
        items: [],
      }));
      setOrgs(res.items);
    }, 250);
    return () => clearTimeout(t);
  }, [orgQuery, from]);

  const plan = plans.find((p) => p.id === planId);
  const m = custom ? Number(minutes) : plan?.minutes;
  const r = custom ? Math.round(Number(rate) * 100) : plan?.rate_paise;
  const preview = m && r && Number.isInteger(m) && m > 0 && r > 0 ? quote(m, r) : null;

  return (
    <div className="backdrop" role="dialog" aria-modal="true" aria-label="Record payment">
      <form
        className="dialog stack"
        style={{ maxWidth: 560, maxHeight: '90vh', overflowY: 'auto' }}
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          try {
            await api('/admin/purchases', {
              method: 'POST',
              body: {
                org_id: orgId,
                ...(from ? { purchase_request_id: from.id } : {}),
                ...(custom
                  ? { minutes: Number(minutes), rate_paise: Math.round(Number(rate) * 100) }
                  : { plan_id: planId }),
                payment_method: method,
                ...(reference.trim() ? { payment_reference: reference.trim() } : {}),
                paid_at: new Date(`${paidOn}T12:00:00+05:30`).toISOString(),
                ...(note.trim() ? { note: note.trim() } : {}),
              },
            });
            onSaved('Payment recorded. Confirm it to add the minutes.');
            onClose();
          } catch (err) {
            setError(errorMessage(err));
            setBusy(false);
          }
        }}
      >
        <h2>Record a payment</h2>
        {from ? (
          <Alert>
            Request from <strong>{from.org_name}</strong> for {from.plan_name} (
            {formatINR(from.quote.total_paise)}){from.note ? ` — “${from.note}”` : ''}
          </Alert>
        ) : (
          <Field label="Organization">
            <input
              placeholder="Search by name or email…"
              value={orgQuery}
              onChange={(e) => setOrgQuery(e.target.value)}
            />
            <select value={orgId} onChange={(e) => setOrgId(e.target.value)} required>
              <option value="">Select organization…</option>
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <label className="check">
          <input type="checkbox" checked={custom} onChange={(e) => setCustom(e.target.checked)} />
          <span>Custom minutes / price (negotiated deal)</span>
        </label>
        {custom ? (
          <div className="grid-2">
            <Field label="Minutes">
              <input
                type="number"
                min={1}
                value={minutes}
                onChange={(e) => setMinutes(e.target.value)}
                required
              />
            </Field>
            <Field label="Price per minute (₹)">
              <input
                type="number"
                min={0.01}
                step="0.01"
                value={rate}
                onChange={(e) => setRate(e.target.value)}
                required
              />
            </Field>
          </div>
        ) : (
          <Field label="Plan">
            <select value={planId} onChange={(e) => setPlanId(e.target.value)} required>
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} — {formatMinutes(p.minutes)} min — {formatINR(p.total_paise)}
                  {p.is_active ? '' : ' (inactive)'}
                </option>
              ))}
            </select>
          </Field>
        )}
        {preview ? (
          <Alert kind="warning">
            Amount that must have been received: <strong>{formatINR(preview.total_paise)}</strong> (
            {formatINR(preview.subtotal_paise)} + {formatINR(preview.gst_paise)} GST)
          </Alert>
        ) : null}
        <div className="grid-2">
          <Field label="Payment method">
            <select value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
              {METHODS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Reference (UTR / UPI ref)"
            hint="The same reference can't be recorded twice"
          >
            <input value={reference} onChange={(e) => setReference(e.target.value)} />
          </Field>
          <Field label="Paid on">
            <input
              type="date"
              value={paidOn}
              onChange={(e) => setPaidOn(e.target.value)}
              required
            />
          </Field>
        </div>
        <Field label="Internal note">
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
        <Alert kind="error">{error}</Alert>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn" disabled={busy || !orgId || !preview}>
            {busy ? 'Saving…' : 'Record payment'}
          </button>
        </div>
      </form>
    </div>
  );
}

export default function AdminPurchasesPage() {
  const staff = useStaff();
  const canRecord = staff.can('purchases.record');
  const canConfirm = staff.can('purchases.confirm');
  const [tab, setTab] = useState<Tab>('requests');
  const [requests, setRequests] = useState<RequestRow[]>();
  const [purchases, setPurchases] = useState<PurchaseRow[]>();
  const [plans, setPlans] = useState<Plan[]>([]);
  const [recording, setRecording] = useState<{ from: RequestRow | null } | null>(null);
  const [dialog, setDialog] = useState<null | {
    kind: 'confirm' | 'void' | 'cancel';
    id: string;
    label: string;
  }>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      setRequests(undefined);
      setPurchases(undefined);
      const [r, p] = await Promise.all([
        api<{ requests: RequestRow[] }>('/admin/purchase-requests?status=open'),
        tab === 'requests'
          ? Promise.resolve({ items: [] as PurchaseRow[] })
          : api<{ items: PurchaseRow[] }>(`/admin/purchases?status=${tab}&limit=100`),
      ]);
      setRequests(r.requests);
      setPurchases(p.items);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [tab]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    api<{ plans: Plan[] }>('/admin/plans')
      .then((d) => setPlans(d.plans))
      .catch(() => {});
  }, []);

  const saved = (message: string) => {
    setNotice(message);
    void load();
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Purchases</h1>
          <p className="muted">
            Customers pay offline; record the payment, then confirm it to add minutes.
          </p>
        </div>
        {canRecord ? (
          <button className="btn" onClick={() => setRecording({ from: null })}>
            Record payment
          </button>
        ) : null}
      </div>
      <div className="stack" style={{ marginBottom: '1rem' }}>
        <Alert kind="error">{error}</Alert>
        <Alert kind="success">{notice}</Alert>
      </div>

      <div className="card">
        <div className="tabs">
          {(
            [
              ['requests', `Requests${requests?.length ? ` (${requests.length})` : ''}`],
              ['pending', 'Waiting for confirmation'],
              ['confirmed', 'Confirmed'],
              ['void', 'Void'],
            ] as [Tab, string][]
          ).map(([id, label]) => (
            <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>

        {tab === 'requests' ? (
          !requests ? (
            <Spinner />
          ) : requests.length === 0 ? (
            <div className="empty">No open purchase requests.</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Requested</th>
                    <th>Organization</th>
                    <th>Plan</th>
                    <th>Amount</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {requests.map((r) => (
                    <tr key={r.id}>
                      <td className="small">
                        {formatDate(r.created_at)}
                        <div className="muted">{r.requested_by_email}</div>
                      </td>
                      <td>
                        <Link href={`/admin/orgs/${r.org_id}`}>{r.org_name}</Link>
                        {r.note ? <div className="small muted">“{r.note}”</div> : null}
                      </td>
                      <td>
                        {r.plan_name}{' '}
                        <span className="small muted">({formatMinutes(r.quote.minutes)} min)</span>
                      </td>
                      <td>{formatINR(r.quote.total_paise)}</td>
                      <td style={{ textAlign: 'right' }}>
                        {canRecord ? (
                          <div className="row" style={{ justifyContent: 'flex-end' }}>
                            <button className="btn small" onClick={() => setRecording({ from: r })}>
                              Record payment
                            </button>
                            <button
                              className="btn secondary small"
                              onClick={() =>
                                setDialog({
                                  kind: 'cancel',
                                  id: r.id,
                                  label: `${r.org_name} – ${r.plan_name}`,
                                })
                              }
                            >
                              Cancel
                            </button>
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : !purchases ? (
          <Spinner />
        ) : purchases.length === 0 ? (
          <div className="empty">Nothing here.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{tab === 'confirmed' ? 'Receipt' : 'Recorded'}</th>
                  <th>Organization</th>
                  <th>Minutes</th>
                  <th>Total</th>
                  <th>Payment</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {purchases.map((p) => (
                  <tr key={p.id}>
                    <td className="small">
                      {p.receipt_number ? <div className="mono">{p.receipt_number}</div> : null}
                      {formatDate(p.confirmed_at ?? p.created_at)}
                      <div className="muted">
                        by {p.confirmed_by_email ?? p.recorded_by_email ?? '—'}
                      </div>
                    </td>
                    <td>
                      <Link href={`/admin/orgs/${p.org_id}`}>{p.org_name}</Link>
                      <div className="small muted">{p.plan_name}</div>
                      {p.void_reason ? (
                        <div className="small muted">Void: {p.void_reason}</div>
                      ) : null}
                    </td>
                    <td>{formatMinutes(p.minutes)}</td>
                    <td>{formatINR(p.total_paise)}</td>
                    <td className="small">
                      <Badge value={p.payment_method} />
                      <div className="mono">{p.payment_reference ?? '—'}</div>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <div className="row" style={{ justifyContent: 'flex-end' }}>
                        {p.status === 'pending' && canConfirm ? (
                          <button
                            className="btn small"
                            onClick={() =>
                              setDialog({
                                kind: 'confirm',
                                id: p.id,
                                label: `${formatMinutes(p.minutes)} minutes for ${p.org_name}`,
                              })
                            }
                          >
                            Confirm
                          </button>
                        ) : null}
                        {p.status === 'confirmed' ? (
                          <button
                            className="btn secondary small"
                            onClick={() =>
                              downloadFile(
                                `/admin/purchases/${p.id}/receipt`,
                                `${(p.receipt_number ?? 'receipt').replace(/\//g, '-')}.pdf`,
                              ).catch((err) => setError(errorMessage(err)))
                            }
                          >
                            Receipt
                          </button>
                        ) : null}
                        {p.status !== 'void' && canConfirm ? (
                          <button
                            className="btn secondary small"
                            onClick={() =>
                              setDialog({
                                kind: 'void',
                                id: p.id,
                                label: `${p.org_name} – ${formatINR(p.total_paise)}`,
                              })
                            }
                          >
                            Void
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {recording ? (
        <RecordDialog
          from={recording.from}
          plans={plans}
          onClose={() => setRecording(null)}
          onSaved={saved}
        />
      ) : null}

      {dialog ? (
        <ConfirmDialog
          title={
            dialog.kind === 'confirm'
              ? 'Confirm payment received?'
              : dialog.kind === 'void'
                ? 'Void this purchase?'
                : 'Cancel this request?'
          }
          message={
            dialog.kind === 'confirm'
              ? `Only confirm after checking the money arrived in the bank. This adds ${dialog.label} and issues a receipt.`
              : dialog.kind === 'void'
                ? `${dialog.label}. If minutes were added and none were used, they are removed.`
                : dialog.label
          }
          confirmLabel={
            dialog.kind === 'confirm'
              ? 'Confirm & add minutes'
              : dialog.kind === 'void'
                ? 'Void'
                : 'Cancel request'
          }
          danger={dialog.kind !== 'confirm'}
          requireReason={dialog.kind !== 'confirm'}
          onClose={() => setDialog(null)}
          onConfirm={async (reason) => {
            if (dialog.kind === 'confirm') {
              const res = await api<{ purchase: { receipt_number: string } }>(
                `/admin/purchases/${dialog.id}/confirm`,
                { method: 'POST' },
              );
              saved(`Confirmed. Receipt ${res.purchase.receipt_number}.`);
            } else if (dialog.kind === 'void') {
              await api(`/admin/purchases/${dialog.id}/void`, { method: 'POST', body: { reason } });
              saved('Purchase voided.');
            } else {
              await api(`/admin/purchase-requests/${dialog.id}/cancel`, {
                method: 'POST',
                body: { reason },
              });
              saved('Request cancelled.');
            }
          }}
        />
      ) : null}
    </>
  );
}
