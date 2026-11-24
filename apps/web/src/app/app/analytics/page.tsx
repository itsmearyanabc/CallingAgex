'use client';

import { useEffect, useState } from 'react';
import { useApp } from '@/components/app-context';
import {
  AnswerRateHeatmap,
  Delta,
  OutcomeBars,
  type DayOutcome,
  type HeatCell,
} from '@/components/charts';
import { Alert, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Totals {
  attempted: number;
  answered: number;
  no_answer: number;
  busy: number;
  failed: number;
  answer_rate: number | null;
  avg_talk_seconds: number | null;
  minutes: number;
}

interface Breakdown {
  id: string | null;
  name: string;
  attempted: number;
  answered: number;
  minutes: number;
  avg_talk_seconds?: number | null;
}

interface Analytics {
  range: { from: string; to: string; days: number };
  current: Totals;
  previous: Totals;
  series: DayOutcome[];
  heatmap: HeatCell[];
  by_campaign: Breakdown[];
  by_agent: Breakdown[];
  filters: { campaigns: { id: string; name: string }[]; agents: { id: string; name: string }[] };
}

const todayIST = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const daysAgo = (n: number) => {
  const d = new Date(`${todayIST()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};
const pct = (n: number | null) => (n == null ? '—' : `${Math.round(n * 100)}%`);
const rate = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');
const secs = (n: number | null) =>
  n == null ? '—' : n >= 60 ? `${Math.floor(n / 60)}m ${n % 60}s` : `${n}s`;

const PRESETS = [
  { label: 'Last 7 days', days: 7 },
  { label: 'Last 30 days', days: 30 },
  { label: 'Last 90 days', days: 90 },
];

function BreakdownTable({
  title,
  rows,
  showTalk,
}: {
  title: string;
  rows: Breakdown[];
  showTalk?: boolean;
}) {
  return (
    <div className="card stack">
      <h2>{title}</h2>
      {rows.length === 0 ? (
        <p className="muted">No calls in this period.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Calls</th>
                <th>Answered</th>
                <th>Answer rate</th>
                {showTalk ? <th>Avg. talk time</th> : null}
                <th>Minutes</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id ?? 'none'}>
                  <td>{r.name}</td>
                  <td>{r.attempted}</td>
                  <td>{r.answered}</td>
                  <td>{rate(r.answered, r.attempted)}</td>
                  {showTalk ? <td>{secs(r.avg_talk_seconds ?? null)}</td> : null}
                  <td>{r.minutes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function AnalyticsPage() {
  const { org } = useApp();
  const [from, setFrom] = useState(daysAgo(29));
  const [to, setTo] = useState(todayIST());
  const [agent, setAgent] = useState('');
  const [campaign, setCampaign] = useState('');
  const [data, setData] = useState<Analytics>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const q = new URLSearchParams({ from, to });
    if (agent) q.set('agent_id', agent);
    if (campaign) q.set('campaign_id', campaign);
    setLoading(true);
    setError('');
    api<Analytics>(`/orgs/${org.id}/analytics?${q}`)
      .then(setData)
      .catch((err) => setError(errorMessage(err)))
      .finally(() => setLoading(false));
  }, [org.id, from, to, agent, campaign]);

  const c = data?.current;
  const p = data?.previous;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Analytics</h1>
          <p className="muted">How your calls are performing. Times are India time.</p>
        </div>
      </div>

      {/* Filters: one row above the charts. */}
      <div
        className="card row"
        style={{ flexWrap: 'wrap', gap: '0.75rem', alignItems: 'flex-end' }}
      >
        <div className="row" style={{ gap: '0.35rem' }}>
          {PRESETS.map((preset) => {
            const active = to === todayIST() && from === daysAgo(preset.days - 1);
            return (
              <button
                key={preset.days}
                type="button"
                className={`btn small ${active ? '' : 'secondary'}`}
                onClick={() => {
                  setFrom(daysAgo(preset.days - 1));
                  setTo(todayIST());
                }}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
        <label className="small">
          From
          <input
            type="date"
            value={from}
            max={to}
            onChange={(e) => e.target.value && setFrom(e.target.value)}
          />
        </label>
        <label className="small">
          To
          <input
            type="date"
            value={to}
            min={from}
            max={todayIST()}
            onChange={(e) => e.target.value && setTo(e.target.value)}
          />
        </label>
        <label className="small">
          Agent
          <select value={agent} onChange={(e) => setAgent(e.target.value)}>
            <option value="">All agents</option>
            {data?.filters.agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <label className="small">
          Campaign
          <select value={campaign} onChange={(e) => setCampaign(e.target.value)}>
            <option value="">All campaigns</option>
            {data?.filters.campaigns.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
              </option>
            ))}
          </select>
        </label>
        {loading && data ? <span className="small muted">Updating…</span> : null}
      </div>

      <Alert kind="error">{error}</Alert>
      {!data && loading ? <Spinner /> : null}

      {c && p && data ? (
        <>
          <div className="cards">
            <div className="card kpi">
              <div className="label">Calls</div>
              <div className="value">{c.attempted.toLocaleString('en-IN')}</div>
              <Delta current={c.attempted} previous={p.attempted} />
            </div>
            <div className="card kpi">
              <div className="label">Answer rate</div>
              <div className="value">{pct(c.answer_rate)}</div>
              <Delta current={c.answer_rate} previous={p.answer_rate} />
            </div>
            <div className="card kpi">
              <div className="label">Avg. talk time</div>
              <div className="value">{secs(c.avg_talk_seconds)}</div>
              <Delta current={c.avg_talk_seconds} previous={p.avg_talk_seconds} />
            </div>
            <div className="card kpi">
              <div className="label">Minutes used</div>
              <div className="value">{c.minutes.toLocaleString('en-IN')}</div>
              <Delta current={c.minutes} previous={p.minutes} />
            </div>
          </div>

          <div className="card stack">
            <h2>Calls per day</h2>
            {c.attempted ? (
              <OutcomeBars data={data.series} />
            ) : (
              <p className="muted">No calls in this period.</p>
            )}
          </div>

          <div className="card stack">
            <h2>Best time to call</h2>
            <p className="small muted">
              Answer rate by weekday and hour. Darker means more people picked up.
            </p>
            {c.attempted ? (
              <AnswerRateHeatmap cells={data.heatmap} />
            ) : (
              <p className="muted">No calls in this period.</p>
            )}
          </div>

          <BreakdownTable title="By campaign" rows={data.by_campaign} showTalk />
          <BreakdownTable title="By agent" rows={data.by_agent} />
        </>
      ) : null}
    </>
  );
}
