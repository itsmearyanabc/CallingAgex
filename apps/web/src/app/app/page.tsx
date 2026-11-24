'use client';

import { can } from '@agex/shared/permissions';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useApp } from '@/components/app-context';
import {
  BLOCKED_REASON,
  CAMPAIGN_STATUS_COLOR,
  ProgressBar,
  type Progress,
} from '@/components/campaign-ui';
import { OutcomeBars, type DayOutcome } from '@/components/charts';
import { Alert, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Totals {
  attempted: number;
  answered: number;
  answer_rate: number | null;
  avg_talk_seconds: number | null;
  minutes: number;
}

interface Dashboard {
  wallet: { available_minutes: number; deficit_minutes: number; low: boolean } | undefined;
  today: Totals;
  last_7_days: Totals;
  last_30_days: Totals;
  series: (DayOutcome & { minutes: number })[];
  active_campaigns: {
    id: string;
    name: string;
    status: string;
    blocked_reason: string | null;
    progress: Progress;
  }[];
  live_campaigns: number;
  recent_calls: {
    id: string;
    to_number: string;
    status: string;
    duration_seconds: number | null;
    provider_created_at: string;
    agent_name: string | null;
  }[];
}

type Steps = Record<
  'profile' | 'agent_created' | 'agent_live' | 'minutes' | 'contacts' | 'campaign',
  boolean
>;

const pct = (n: number | null) => (n == null ? '—' : `${Math.round(n * 100)}%`);

export default function DashboardPage() {
  const { me, org } = useApp();
  const [data, setData] = useState<Dashboard>();
  const [steps, setSteps] = useState<Steps>();
  const [error, setError] = useState('');

  useEffect(() => {
    setData(undefined);
    Promise.all([
      api<Dashboard>(`/orgs/${org.id}/dashboard`),
      api<{ steps: Steps }>(`/orgs/${org.id}/onboarding`),
    ])
      .then(([d, o]) => {
        setData(d);
        setSteps(o.steps);
      })
      .catch((err) => setError(errorMessage(err)));
  }, [org.id]);

  const checklist = steps
    ? [
        { done: true, label: 'Verify your email' },
        { done: steps.profile, label: 'Complete your business profile', href: '/app/settings' },
        { done: steps.agent_created, label: 'Create your first AI agent', href: '/app/agents/new' },
        {
          done: steps.agent_live,
          label: 'Your agent goes live (set up by our team)',
          href: '/app/agents',
        },
        { done: steps.minutes, label: 'Buy minutes', href: '/app/billing' },
        { done: steps.contacts, label: 'Import contacts', href: '/app/contacts' },
        { done: steps.campaign, label: 'Launch your first campaign', href: '/app/campaigns/new' },
      ]
    : [];
  const doneCount = checklist.filter((s) => s.done).length;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Welcome{me.user.full_name ? `, ${me.user.full_name.split(' ')[0]}` : ''}</h1>
          <p className="muted">{org.name}</p>
        </div>
        <Link className="btn secondary" href="/app/analytics">
          Analytics →
        </Link>
      </div>
      <Alert kind="error">{error}</Alert>
      {!data && !error ? <Spinner /> : null}
      {data ? (
        <>
          {data.wallet?.low ? (
            <div style={{ marginBottom: '1rem' }}>
              <Alert kind="warning">
                Your minutes are running low ({data.wallet.available_minutes} left).{' '}
                <Link href="/app/billing">Buy minutes</Link> so your campaigns don&apos;t pause.
              </Alert>
            </div>
          ) : null}
          <div className="cards">
            <div className="card kpi">
              <div className="label">Minutes left</div>
              <div className="value">
                {data.wallet?.available_minutes.toLocaleString('en-IN') ?? '—'}
              </div>
              {data.wallet?.deficit_minutes ? (
                <div className="small delta-down">{data.wallet.deficit_minutes} min owed</div>
              ) : null}
            </div>
            <div className="card kpi">
              <div className="label">Calls today</div>
              <div className="value">{data.today.attempted.toLocaleString('en-IN')}</div>
              <div className="small muted">{data.today.answered} answered</div>
            </div>
            <div className="card kpi">
              <div className="label">Answer rate (7 days)</div>
              <div className="value">{pct(data.last_7_days.answer_rate)}</div>
              <div className="small muted">{data.last_7_days.attempted} calls</div>
            </div>
            <div className="card kpi">
              <div className="label">Minutes used (30 days)</div>
              <div className="value">{data.last_30_days.minutes.toLocaleString('en-IN')}</div>
            </div>
            <div className="card kpi">
              <div className="label">Live campaigns</div>
              <div className="value">{data.live_campaigns}</div>
            </div>
          </div>

          {checklist.length && doneCount < checklist.length ? (
            <div className="card stack">
              <div className="row between">
                <h2>Get started</h2>
                <span className="muted small">
                  {doneCount} of {checklist.length} done
                </span>
              </div>
              <ol className="stack" style={{ margin: 0, paddingLeft: '1.2rem' }}>
                {checklist.map((step) => (
                  <li key={step.label}>
                    <span style={{ textDecoration: step.done ? 'line-through' : undefined }}>
                      {step.href && !step.done ? (
                        <Link href={step.href}>{step.label}</Link>
                      ) : (
                        step.label
                      )}
                    </span>{' '}
                    {step.done ? <span className="badge green">done</span> : null}
                  </li>
                ))}
              </ol>
            </div>
          ) : null}

          <div className="card stack">
            <h2>Calls in the last 14 days</h2>
            {data.series.some((d) => d.answered + d.no_answer + d.busy + d.failed > 0) ? (
              <OutcomeBars data={data.series} />
            ) : (
              <p className="muted">
                No calls yet. Once a campaign runs, daily results appear here.
              </p>
            )}
          </div>

          {data.active_campaigns.length ? (
            <div className="card stack">
              <div className="row between">
                <h2>Active campaigns</h2>
                <Link href="/app/campaigns" className="small">
                  All campaigns
                </Link>
              </div>
              {data.active_campaigns.map((c) => (
                <div key={c.id} className="stack" style={{ gap: '0.35rem' }}>
                  <div className="row between">
                    <Link href={`/app/campaigns/${c.id}`}>
                      <strong>{c.name}</strong>
                    </Link>
                    <span className={`badge ${CAMPAIGN_STATUS_COLOR[c.status] ?? ''}`}>
                      {c.status}
                    </span>
                  </div>
                  <ProgressBar progress={c.progress} />
                  {c.blocked_reason ? (
                    <div className="small muted">
                      {BLOCKED_REASON[c.blocked_reason] ?? c.blocked_reason}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}

          {can(org.role, 'calls.view') && data.recent_calls.length ? (
            <div className="card stack">
              <div className="row between">
                <h2>Recent calls</h2>
                <Link href="/app/calls" className="small">
                  All calls
                </Link>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Number</th>
                      <th>Agent</th>
                      <th>Outcome</th>
                      <th>Duration</th>
                      <th>When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.recent_calls.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <Link href={`/app/calls/${c.id}`}>{c.to_number}</Link>
                        </td>
                        <td>{c.agent_name ?? '—'}</td>
                        <td>{c.status.replace('_', ' ')}</td>
                        <td>{c.duration_seconds != null ? `${c.duration_seconds}s` : '—'}</td>
                        <td>{formatDate(c.provider_created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </>
  );
}
