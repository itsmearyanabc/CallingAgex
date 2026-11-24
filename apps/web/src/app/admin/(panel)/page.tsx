'use client';

import { formatINR, formatMinutes } from '@agex/shared/money';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useStaff } from '@/components/admin-context';
import { AuditTable } from '@/components/audit-table';
import { DailyBars } from '@/components/charts';
import { AlertRow, type StaffAlert } from '@/components/staff-alerts';
import { Alert, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Kpis {
  purchases: number;
  revenue_sold_paise: number;
  gst_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  igst_paise: number;
  minutes_sold: number;
  minutes_granted: number;
  minutes_used: number;
  revenue_consumed_paise: number;
  provider_cost_paise: number;
  gross_margin_paise: number;
  margin_pct: number | null;
  calls_attempted: number;
  answer_rate: number | null;
  signups: number;
  new_paying_orgs: number;
}

interface Pool {
  estimate_minutes: number | null;
  liability_minutes: number;
  coverage: number | null;
}

interface Dashboard {
  range: { from: string; to: string };
  kpis: Kpis;
  pool: Pool;
  customers: { orgs: number; paying: number; active_paying: number };
  series: { day: string; sold_paise: string; consumed_paise: string; minutes: number }[];
  funnel: Record<string, number>;
  top_customers: {
    id: string;
    name: string;
    minutes: number;
    calls: number;
    available_minutes: number | null;
  }[];
  live: { running_campaigns: number; active_lanes: number; calls_15m: number };
  alerts: StaffAlert[];
}

const PERIODS = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7 days' },
  { value: 'mtd', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
] as const;

const FUNNEL = [
  ['signed_up', 'Signed up'],
  ['org_created', 'Created organization'],
  ['agent_submitted', 'Submitted an agent'],
  ['agent_live', 'Agent live'],
  ['paid', 'Paid'],
  ['first_campaign', 'Launched a campaign'],
] as const;

const pct = (n: number | null) => (n == null ? '—' : `${Math.round(n * 100)}%`);

export default function AdminDashboardPage() {
  const staff = useStaff();
  const [period, setPeriod] = useState<(typeof PERIODS)[number]['value']>('mtd');
  const [data, setData] = useState<Dashboard>();
  const [error, setError] = useState('');

  useEffect(() => {
    setError('');
    api<Dashboard>(`/admin/dashboard?period=${period}`)
      .then(setData)
      .catch((err) => setError(errorMessage(err)));
  }, [period]);

  const k = data?.kpis;
  const pool = data?.pool;
  const funnelMax = Math.max(1, ...FUNNEL.map(([key]) => data?.funnel[key] ?? 0));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Dashboard</h1>
          <p className="muted">
            Money excludes GST unless labelled · India time · signed in as {staff.email}
          </p>
        </div>
        <div className="row" style={{ gap: '0.35rem' }}>
          {PERIODS.map((p) => (
            <button
              key={p.value}
              className={`btn small ${period === p.value ? '' : 'secondary'}`}
              onClick={() => setPeriod(p.value)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>
      <Alert kind="error">{error}</Alert>
      {!data && !error ? <Spinner /> : null}

      {data && k && pool ? (
        <>
          {data.alerts.length ? (
            <div className="alert-strip">
              {data.alerts.slice(0, 5).map((a) => (
                <AlertRow key={a.id} alert={a} />
              ))}
              {data.alerts.length > 5 ? (
                <Link href="/admin/alerts" className="small">
                  {data.alerts.length - 5} more alert(s)
                </Link>
              ) : null}
            </div>
          ) : null}

          <div className="cards">
            <div className="card kpi">
              <div className="label">Revenue sold</div>
              <div className="value">{formatINR(k.revenue_sold_paise)}</div>
              <div className="small muted">{k.purchases} purchase(s)</div>
            </div>
            <div className="card kpi">
              <div className="label">GST collected</div>
              <div className="value">{formatINR(k.gst_paise)}</div>
              <div className="small muted">
                CGST {formatINR(k.cgst_paise)} · SGST {formatINR(k.sgst_paise)} · IGST{' '}
                {formatINR(k.igst_paise)}
              </div>
            </div>
            <div className="card kpi">
              <div className="label">Minutes sold / used</div>
              <div className="value">
                {formatMinutes(k.minutes_sold)} / {formatMinutes(k.minutes_used)}
              </div>
              {k.minutes_granted ? (
                <div className="small muted">{formatMinutes(k.minutes_granted)} given free</div>
              ) : null}
            </div>
            <div className="card kpi">
              <div className="label">Gross margin</div>
              <div className="value">{formatINR(k.gross_margin_paise)}</div>
              <div className="small muted">
                {pct(k.margin_pct)} of {formatINR(k.revenue_consumed_paise)} used · provider{' '}
                {formatINR(k.provider_cost_paise)}
              </div>
            </div>
            <div className="card kpi">
              <div className="label">Paying customers</div>
              <div className="value">{data.customers.paying}</div>
              <div className="small muted">
                {data.customers.active_paying} active · {k.new_paying_orgs} new · {k.signups}{' '}
                sign-ups
              </div>
            </div>
            <div className="card kpi">
              <div className="label">Pool coverage</div>
              <div
                className={`value ${pool.coverage != null && pool.coverage < 1.2 ? 'delta-down' : ''}`}
              >
                {pool.coverage == null ? '—' : `${pool.coverage.toFixed(1)}×`}
              </div>
              <div className="small muted">
                {pool.estimate_minutes == null ? (
                  <Link href="/admin/pool">Record the pool balance</Link>
                ) : (
                  <>
                    ≈ {formatMinutes(pool.estimate_minutes)} pool ·{' '}
                    {formatMinutes(pool.liability_minutes)} owed
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="grid-2">
            <div className="card stack">
              <h2>Revenue sold vs used (30 days)</h2>
              <DailyBars
                ariaLabel="Revenue sold and revenue used per day"
                data={data.series.map((d) => ({
                  day: d.day,
                  sold: Number(d.sold_paise),
                  used: Number(d.consumed_paise),
                }))}
                series={[
                  { key: 'sold', label: 'Sold', color: 'var(--series-1)' },
                  { key: 'used', label: 'Used', color: 'var(--series-2)' },
                ]}
                format={(n) => formatINR(Math.round(n)).replace(/\.00$/, '')}
              />
            </div>
            <div className="card stack">
              <h2>Minutes used per day (30 days)</h2>
              <DailyBars
                ariaLabel="Billed minutes per day"
                data={data.series.map((d) => ({ day: d.day, minutes: d.minutes }))}
                series={[{ key: 'minutes', label: 'Minutes', color: 'var(--series-1)' }]}
              />
              <div className="small muted">
                Answer rate in the selected period: {pct(k.answer_rate)} of{' '}
                {k.calls_attempted.toLocaleString('en-IN')} calls
              </div>
            </div>
          </div>

          <div className="grid-2">
            <div className="card stack">
              <h2>Sign-up funnel</h2>
              <p className="small muted" style={{ margin: 0 }}>
                Organizations created {data.range.from} to {data.range.to}, by how far they got.
              </p>
              {FUNNEL.map(([key, label]) => (
                <div key={key} className="funnel-row">
                  <span>{label}</span>
                  <div
                    className="funnel-bar"
                    style={{ width: `${((data.funnel[key] ?? 0) / funnelMax) * 100}%` }}
                  />
                  <strong style={{ textAlign: 'right' }}>{data.funnel[key] ?? 0}</strong>
                </div>
              ))}
            </div>
            <div className="card stack">
              <h2>Top customers by minutes (30 days)</h2>
              {data.top_customers.length === 0 ? (
                <p className="muted">No calls yet.</p>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Organization</th>
                        <th>Minutes</th>
                        <th>Calls</th>
                        <th>Balance</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.top_customers.map((c) => (
                        <tr key={c.id}>
                          <td>
                            <Link href={`/admin/orgs/${c.id}`}>{c.name}</Link>
                          </td>
                          <td>{c.minutes}</td>
                          <td>{c.calls}</td>
                          <td>{c.available_minutes ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          <div className="card row between" style={{ flexWrap: 'wrap' }}>
            <span>
              <strong>Live now:</strong> {data.live.running_campaigns} running campaign(s) ·{' '}
              {data.live.active_lanes} active lane(s) · {data.live.calls_15m} call(s) in the last 15
              min
            </span>
            <Link href="/admin/system" className="small">
              System →
            </Link>
          </div>

          <div className="card">
            <h2>Recent activity</h2>
            <AuditTable basePath="/admin/audit-logs?limit=15" showOrg />
          </div>
        </>
      ) : null}
    </>
  );
}
