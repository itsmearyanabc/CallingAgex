'use client';

import { formatINR, formatMinutes } from '@agex/shared/money';
import { can } from '@agex/shared/permissions';
import { useCallback, useEffect, useState } from 'react';
import { PayOnlineButton } from '@/components/pay-online';
import { useApp } from '@/components/app-context';
import { Alert, Badge, CopyButton, formatDate, Spinner } from '@/components/ui';
import { api, downloadFile, errorMessage } from '@/lib/api';

interface Wallet {
  available_minutes: number;
  held_minutes: number;
  deficit_minutes: number;
  lifetime_credited_minutes: string;
  lifetime_used_minutes: string;
  low_balance: boolean;
  low_balance_minutes: number;
}
interface Plan {
  id: string;
  name: string;
  description: string | null;
  minutes: number;
  rate_paise: number;
  gst_rate_bp: number;
  subtotal_paise: number;
  gst_paise: number;
  total_paise: number;
  badge: string | null;
}
interface Payment {
  payee: string;
  bank_details: Record<string, string> | null;
  support_email: string | null;
}
interface RequestRow {
  id: string;
  status: string;
  plan_name: string;
  quote: { minutes: number; total_paise: number };
  created_at: string;
  cancel_reason: string | null;
}
interface Purchase {
  id: string;
  plan_name: string | null;
  minutes: number;
  total_paise: string;
  receipt_number: string;
  confirmed_at: string;
  payment_method: string;
  payment_reference: string | null;
}
interface LedgerRow {
  id: string;
  created_at: string;
  label: string;
  entry_type: string;
  available_delta: number;
  held_delta: number;
  available_after: number;
  reason: string | null;
}

const BANK_LABELS: Record<string, string> = {
  upi: 'UPI ID',
  account_name: 'Account name',
  account_number: 'Account number',
  ifsc: 'IFSC',
};

function PaymentInstructions({
  plan,
  payment,
  requestId,
  onClose,
}: {
  plan: Plan;
  payment: Payment;
  requestId: string;
  onClose: () => void;
}) {
  const details = Object.entries(payment.bank_details ?? {});
  return (
    <div className="backdrop" role="dialog" aria-modal="true" aria-label="How to pay">
      <div className="dialog stack">
        <h2>Pay {formatINR(plan.total_paise)}</h2>
        <p className="muted small">
          {plan.name}: {formatMinutes(plan.minutes)} minutes · {formatINR(plan.subtotal_paise)} +{' '}
          {formatINR(plan.gst_paise)} GST
        </p>
        {details.length ? (
          <dl className="details">
            <dt>Pay to</dt>
            <dd>{payment.payee}</dd>
            {details.map(([key, value]) => (
              <div key={key} style={{ display: 'contents' }}>
                <dt>{BANK_LABELS[key] ?? key}</dt>
                <dd className="row">
                  <span className="mono">{value}</span> <CopyButton text={value} />
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <Alert kind="warning">
            Payment details are not set up yet.{' '}
            {payment.support_email ? `Contact ${payment.support_email}.` : 'Contact support.'}
          </Alert>
        )}
        <Alert>
          After paying, keep the UPI / bank reference number. Our team checks the payment and adds
          the minutes to your wallet, usually within a few hours. Request ID:{' '}
          <span className="mono">{requestId.slice(0, 8)}</span>
        </Alert>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

export default function BillingPage() {
  const { org } = useApp();
  const canView = can(org.role, 'billing.view');
  const canBuy = can(org.role, 'billing.request') && org.status === 'active';
  const [wallet, setWallet] = useState<Wallet>();
  const [plans, setPlans] = useState<Plan[]>([]);
  const [requests, setRequests] = useState<RequestRow[]>([]);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [tab, setTab] = useState<'requests' | 'receipts' | 'statement'>('requests');
  const [pay, setPay] = useState<{ plan: Plan; payment: Payment; requestId: string } | null>(null);
  const [error, setError] = useState('');
  const [busyPlan, setBusyPlan] = useState('');
  const [online, setOnline] = useState(false);
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      const [w, p] = await Promise.all([
        api<{ wallet: Wallet }>(`/orgs/${org.id}/wallet`),
        api<{ plans: Plan[] }>(`/orgs/${org.id}/plans`),
      ]);
      setWallet(w.wallet);
      setPlans(p.plans);
      api<{ enabled: boolean }>(`/orgs/${org.id}/payments/config`)
        .then((c) => setOnline(c.enabled))
        .catch(() => setOnline(false));
      if (canView) {
        const [r, pu, l] = await Promise.all([
          api<{ requests: RequestRow[] }>(`/orgs/${org.id}/purchase-requests`),
          api<{ purchases: Purchase[] }>(`/orgs/${org.id}/purchases`),
          api<{ items: LedgerRow[] }>(`/orgs/${org.id}/ledger?limit=100`),
        ]);
        setRequests(r.requests);
        setPurchases(pu.purchases);
        setLedger(l.items);
      }
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [org.id, canView]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!wallet) return error ? <Alert kind="error">{error}</Alert> : <Spinner />;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Billing & minutes</h1>
          <p className="muted">
            {org.brand
              ? 'Prepaid minutes. Minutes never expire.'
              : 'Prepaid. ₹5 per minute + GST. Minutes never expire.'}
          </p>
        </div>
      </div>
      <div className="stack" style={{ marginBottom: '1rem' }}>
        <Alert kind="error">{error}</Alert>
        {notice ? <Alert kind="success">{notice}</Alert> : null}
        {wallet.deficit_minutes > 0 ? (
          <Alert kind="error">
            Your calls used {formatMinutes(wallet.deficit_minutes)} more minutes than your balance.
            New calls are paused until you add minutes; the overrun is settled from your next
            purchase.
          </Alert>
        ) : wallet.low_balance ? (
          <Alert kind="warning">
            Your balance is low. Add minutes to keep your campaigns running.
          </Alert>
        ) : null}
      </div>

      <div className="cards">
        <div className="card kpi">
          <div className="label">Available minutes</div>
          <div className="value">{formatMinutes(Math.max(0, wallet.available_minutes))}</div>
        </div>
        <div className="card kpi">
          <div className="label">Reserved for running calls</div>
          <div className="value">{formatMinutes(wallet.held_minutes)}</div>
        </div>
        <div className="card kpi">
          <div className="label">Used so far</div>
          <div className="value">{formatMinutes(wallet.lifetime_used_minutes)}</div>
        </div>
        <div className="card kpi">
          <div className="label">Bought so far</div>
          <div className="value">{formatMinutes(wallet.lifetime_credited_minutes)}</div>
        </div>
      </div>

      <div className="card stack">
        <h2>Buy minutes</h2>
        {org.brand ? (
          <div className="empty">
            Your minutes are provided by {org.brand.name}. To add more, contact them
            {org.brand.support_email ? (
              <>
                {' '}
                at <a href={`mailto:${org.brand.support_email}`}>{org.brand.support_email}</a>
              </>
            ) : null}
            {org.brand.support_phone ? <> or call {org.brand.support_phone}</> : null}.
          </div>
        ) : plans.length === 0 ? (
          <div className="empty">No plans are available yet. Please contact support.</div>
        ) : (
          <div className="cards" style={{ marginBottom: 0 }}>
            {plans.map((plan) => (
              <div key={plan.id} className="card stack" style={{ boxShadow: 'none' }}>
                <div className="row between">
                  <h3 style={{ margin: 0 }}>{plan.name}</h3>
                  {plan.badge ? <span className="badge indigo">{plan.badge}</span> : null}
                </div>
                <div>
                  <div className="kpi">
                    <div className="value">{formatMinutes(plan.minutes)} min</div>
                  </div>
                  <div className="small muted">
                    {formatINR(plan.rate_paise)}/min · {formatINR(plan.subtotal_paise)} +{' '}
                    {formatINR(plan.gst_paise)} GST
                  </div>
                  <div style={{ fontWeight: 700, marginTop: '0.25rem' }}>
                    {formatINR(plan.total_paise)} total
                  </div>
                </div>
                {plan.description ? <p className="small muted">{plan.description}</p> : null}
                {canBuy && online ? (
                  <PayOnlineButton
                    orgId={org.id}
                    planId={plan.id}
                    onDone={(message) => {
                      setNotice(message);
                      setError('');
                      void load();
                    }}
                    onError={(message) => setError(message)}
                  />
                ) : null}
                {canBuy ? (
                  <button
                    className={online ? 'btn secondary' : 'btn'}
                    disabled={busyPlan === plan.id}
                    onClick={async () => {
                      setBusyPlan(plan.id);
                      setError('');
                      try {
                        const res = await api<{ request: { id: string }; payment: Payment }>(
                          `/orgs/${org.id}/purchase-requests`,
                          { method: 'POST', body: { plan_id: plan.id } },
                        );
                        setPay({ plan, payment: res.payment, requestId: res.request.id });
                        await load();
                      } catch (err) {
                        setError(errorMessage(err));
                      } finally {
                        setBusyPlan('');
                      }
                    }}
                  >
                    {online ? 'Pay by bank transfer / UPI' : 'Buy'}
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        )}
        {!canBuy ? <p className="small muted">Only admins and owners can buy minutes.</p> : null}
      </div>

      {canView ? (
        <div className="card">
          <div className="tabs" role="tablist">
            {(
              [
                ['requests', 'Purchase requests'],
                ['receipts', 'Receipts'],
                ['statement', 'Minutes statement'],
              ] as const
            ).map(([id, label]) => (
              <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
                {label}
              </button>
            ))}
          </div>

          {tab === 'requests' ? (
            requests.length === 0 ? (
              <div className="empty">No purchase requests yet.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Requested</th>
                      <th>Plan</th>
                      <th>Amount</th>
                      <th>Status</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {requests.map((r) => (
                      <tr key={r.id}>
                        <td className="small">{formatDate(r.created_at)}</td>
                        <td>
                          {r.plan_name}{' '}
                          <span className="muted small">
                            ({formatMinutes(r.quote.minutes)} min)
                          </span>
                        </td>
                        <td>{formatINR(r.quote.total_paise)}</td>
                        <td>
                          <Badge value={r.status === 'open' ? 'pending' : r.status} />
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          {r.status === 'open' && canBuy ? (
                            <button
                              className="btn secondary small"
                              onClick={async () => {
                                try {
                                  await api(`/orgs/${org.id}/purchase-requests/${r.id}/cancel`, {
                                    method: 'POST',
                                  });
                                  await load();
                                } catch (err) {
                                  setError(errorMessage(err));
                                }
                              }}
                            >
                              Cancel
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : null}

          {tab === 'receipts' ? (
            purchases.length === 0 ? (
              <div className="empty">No purchases yet.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Receipt</th>
                      <th>Date</th>
                      <th>Minutes</th>
                      <th>Total</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {purchases.map((p) => (
                      <tr key={p.id}>
                        <td className="mono">{p.receipt_number}</td>
                        <td className="small">{formatDate(p.confirmed_at)}</td>
                        <td>{formatMinutes(p.minutes)}</td>
                        <td>{formatINR(p.total_paise)}</td>
                        <td style={{ textAlign: 'right' }}>
                          <button
                            className="btn secondary small"
                            onClick={() =>
                              downloadFile(
                                `/orgs/${org.id}/purchases/${p.id}/receipt`,
                                `${p.receipt_number.replace(/\//g, '-')}.pdf`,
                              ).catch((err) => setError(errorMessage(err)))
                            }
                          >
                            Download PDF
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : null}

          {tab === 'statement' ? (
            ledger.length === 0 ? (
              <div className="empty">No activity yet.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>What</th>
                      <th style={{ textAlign: 'right' }}>Change</th>
                      <th style={{ textAlign: 'right' }}>Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ledger.map((row) => (
                      <tr key={row.id}>
                        <td className="small">{formatDate(row.created_at)}</td>
                        <td>
                          {row.label}
                          {row.reason ? <div className="small muted">{row.reason}</div> : null}
                        </td>
                        <td
                          style={{ textAlign: 'right' }}
                          className={row.available_delta < 0 ? '' : 'muted'}
                        >
                          {row.available_delta > 0 ? '+' : ''}
                          {formatMinutes(row.available_delta)}
                        </td>
                        <td style={{ textAlign: 'right' }}>{formatMinutes(row.available_after)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : null}
        </div>
      ) : null}

      {pay ? <PaymentInstructions {...pay} onClose={() => setPay(null)} /> : null}
    </>
  );
}
