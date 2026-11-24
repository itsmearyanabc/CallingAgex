'use client';

import { formatINR } from '@agex/shared/money';
import { useEffect, useState } from 'react';
import { useStaff } from '@/components/admin-context';
import { Alert, Spinner } from '@/components/ui';
import { api, downloadFile, errorMessage } from '@/lib/api';

type Row = Record<string, string | number | null>;
type Column = [key: string, label: string, kind?: 'money' | 'pct' | 'date'];

const REPORTS: { id: string; label: string; hint: string; columns: Column[] }[] = [
  {
    id: 'revenue',
    label: 'Revenue & GST',
    hint: 'Confirmed purchases per day (India date of confirmation).',
    columns: [
      ['day', 'Date'],
      ['purchases', 'Purchases'],
      ['minutes', 'Minutes'],
      ['subtotal_paise', 'Taxable value', 'money'],
      ['cgst_paise', 'CGST', 'money'],
      ['sgst_paise', 'SGST', 'money'],
      ['igst_paise', 'IGST', 'money'],
      ['total_paise', 'Total', 'money'],
    ],
  },
  {
    id: 'gst-register',
    label: 'GST register',
    hint: 'One row per confirmed purchase, for your CA.',
    columns: [
      ['receipt_number', 'Receipt no.'],
      ['date', 'Date'],
      ['buyer_name', 'Buyer'],
      ['buyer_gstin', 'GSTIN'],
      ['buyer_state', 'State'],
      ['subtotal_paise', 'Taxable value', 'money'],
      ['cgst_paise', 'CGST', 'money'],
      ['sgst_paise', 'SGST', 'money'],
      ['igst_paise', 'IGST', 'money'],
      ['total_paise', 'Total', 'money'],
      ['payment_method', 'Method'],
      ['payment_reference', 'Reference'],
    ],
  },
  {
    id: 'usage',
    label: 'Usage',
    hint: 'Calls and billed minutes per organization (by call date).',
    columns: [
      ['org_name', 'Organization'],
      ['calls', 'Calls'],
      ['answered', 'Answered'],
      ['minutes', 'Billed minutes'],
    ],
  },
  {
    id: 'margin',
    label: 'Margin',
    hint: 'Revenue from used minutes, minus provider cost (including internal calls).',
    columns: [
      ['org_name', 'Organization'],
      ['minutes', 'Billed minutes'],
      ['internal_minutes', 'Internal minutes'],
      ['revenue_paise', 'Revenue', 'money'],
      ['provider_cost_paise', 'Provider cost', 'money'],
      ['margin_paise', 'Margin', 'money'],
    ],
  },
  {
    id: 'liability',
    label: 'Liability',
    hint: 'Minutes customers have paid for and not used yet (today, whatever the period).',
    columns: [
      ['org_name', 'Organization'],
      ['available_minutes', 'Available'],
      ['held_minutes', 'Held'],
      ['deficit_minutes', 'Deficit'],
      ['unused_minutes', 'Unused minutes'],
      ['unused_value_paise', 'Unused value', 'money'],
      ['last_call_at', 'Last call', 'date'],
    ],
  },
  {
    id: 'customers',
    label: 'Customers',
    hint: 'Sign-ups by week, and how far the organizations created that week got.',
    columns: [
      ['week', 'Week starting'],
      ['signups', 'Sign-ups'],
      ['orgs', 'Organizations'],
      ['agent_live', 'Agent live'],
      ['paid', 'Paid'],
      ['launched', 'Launched a campaign'],
    ],
  },
];

const PERIODS = [
  { value: 'mtd', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
  { value: '30d', label: '30 days' },
  { value: '7d', label: '7 days' },
] as const;

function cell(value: Row[string], kind?: Column[2]) {
  if (value == null || value === '') return '—';
  if (kind === 'money') return formatINR(value);
  if (kind === 'date') return new Date(String(value)).toLocaleDateString('en-IN');
  return typeof value === 'number' ? value.toLocaleString('en-IN') : value;
}

export default function AdminReportsPage() {
  const staff = useStaff();
  const [report, setReport] = useState(REPORTS[0]!);
  const [period, setPeriod] = useState<string>('mtd');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [rows, setRows] = useState<Row[]>();
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState(false);

  const query = period === 'custom' && from && to ? `from=${from}&to=${to}` : `period=${period}`;

  useEffect(() => {
    if (!staff.can('reports.view')) return;
    if (period === 'custom' && !(from && to)) return;
    setRows(undefined);
    setError('');
    api<{ rows: Row[] }>(`/admin/reports/${report.id}?${query}`)
      .then((d) => setRows(d.rows))
      .catch((err) => setError(errorMessage(err)));
  }, [report, query, period, from, to, staff]);

  if (!staff.can('reports.view')) {
    return <Alert kind="info">Reports are available to finance and admin staff.</Alert>;
  }

  const totals = report.columns.map(([key, , kind]) =>
    kind === 'money' || ['minutes', 'calls', 'answered', 'purchases'].includes(key)
      ? (rows ?? []).reduce((n, r) => n + Number(r[key] ?? 0), 0)
      : null,
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Reports</h1>
          <p className="muted">{report.hint}</p>
        </div>
        <button
          className="btn secondary"
          disabled={downloading || !rows}
          onClick={async () => {
            setDownloading(true);
            try {
              await downloadFile(
                `/admin/reports/${report.id}?${query}&format=csv`,
                `${report.id}.csv`,
              );
            } catch (err) {
              setError(errorMessage(err));
            } finally {
              setDownloading(false);
            }
          }}
        >
          {downloading ? 'Preparing…' : 'Download CSV'}
        </button>
      </div>
      <div className="tabs" role="tablist">
        {REPORTS.map((r) => (
          <button
            key={r.id}
            role="tab"
            aria-selected={r.id === report.id}
            className={r.id === report.id ? 'active' : ''}
            onClick={() => setReport(r)}
          >
            {r.label}
          </button>
        ))}
      </div>
      {report.id !== 'liability' ? (
        <div className="row" style={{ gap: '0.35rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
          {PERIODS.map((p) => (
            <button
              key={p.value}
              className={`btn small ${period === p.value ? '' : 'secondary'}`}
              onClick={() => setPeriod(p.value)}
            >
              {p.label}
            </button>
          ))}
          <button
            className={`btn small ${period === 'custom' ? '' : 'secondary'}`}
            onClick={() => setPeriod('custom')}
          >
            Custom
          </button>
          {period === 'custom' ? (
            <>
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              <span className="muted">to</span>
              <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
            </>
          ) : null}
        </div>
      ) : null}
      <Alert kind="error">{error}</Alert>
      {!rows && !error && !(period === 'custom' && !(from && to)) ? <Spinner /> : null}
      {rows ? (
        <div className="card">
          {rows.length === 0 ? (
            <p className="muted">Nothing in this period.</p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    {report.columns.map(([key, label]) => (
                      <th key={key}>{label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i}>
                      {report.columns.map(([key, , kind]) => (
                        <td key={key}>{cell(r[key] ?? null, kind)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
                {totals.some((t) => t != null) && rows.length > 1 ? (
                  <tfoot>
                    <tr>
                      {report.columns.map(([key, , kind], i) => (
                        <th key={key}>
                          {i === 0 ? 'Total' : totals[i] == null ? '' : cell(totals[i]!, kind)}
                        </th>
                      ))}
                    </tr>
                  </tfoot>
                ) : null}
              </table>
            </div>
          )}
        </div>
      ) : null}
    </>
  );
}
