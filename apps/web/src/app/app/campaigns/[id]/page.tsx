'use client';

import { formatINR, formatMinutes } from '@agex/shared/money';
import { can } from '@agex/shared/permissions';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useApp } from '@/components/app-context';
import {
  BLOCKED_REASON,
  CAMPAIGN_STATUS_COLOR,
  DAY_LABELS,
  ProgressBar,
  type Progress,
} from '@/components/campaign-ui';
import { Alert, ConfirmDialog, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Detail {
  campaign: {
    id: string;
    name: string;
    status: string;
    blocked_reason: string | null;
    purpose: string;
    agent_name: string;
    window_start: string;
    window_end: string;
    days_of_week: number[];
    est_minutes_per_call: number;
    schedule_start_at: string | null;
    started_at: string | null;
    completed_at: string | null;
    stop_reason: string | null;
  };
  progress: Progress & {
    current_batch: { numbers_count: number; provider_dispatched: number | null } | null;
  };
  audience: {
    total: number;
    opted_out: number;
    suppressed: number;
    withdrawn: number;
    eligible: number;
  } | null;
  wallet_minutes: number;
  batch_size: number;
  compliance: { text: string; version: string };
}
interface Recipient {
  phone_e164: string;
  name: string | null;
  status: string;
  skip_reason: string | null;
  call_id: string | null;
  duration_seconds: number | null;
  summary: string | null;
}

const RECIPIENT_FILTERS = [
  '',
  'answered',
  'no_answer',
  'busy',
  'failed',
  'pending',
  'skipped',
  'no_result',
  'canceled',
];

export default function CampaignDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { org } = useApp();
  const manage = can(org.role, 'campaigns.manage') && org.status === 'active';
  const [data, setData] = useState<Detail>();
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [filter, setFilter] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [stopping, setStopping] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await api<Detail>(`/orgs/${org.id}/campaigns/${id}`);
      setData(d);
      if (d.campaign.status !== 'draft' && can(org.role, 'contacts.view')) {
        const r = await api<{ items: Recipient[] }>(
          `/orgs/${org.id}/campaigns/${id}/recipients${filter ? `?status=${filter}` : ''}`,
        );
        setRecipients(r.items);
      }
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [org.id, org.role, id, filter]);
  useEffect(() => {
    void load();
  }, [load]);
  const running = data?.campaign.status === 'running';
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void load(), 10_000);
    return () => clearInterval(t);
  }, [running, load]);

  const act = async (path: string, message: string) => {
    setError('');
    try {
      await api(`/orgs/${org.id}/campaigns/${id}/${path}`, { method: 'POST' });
      setNotice(message);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  if (!data) return error ? <Alert kind="error">{error}</Alert> : <Spinner />;
  const c = data.campaign;
  const a = data.audience;
  const worstMinutes = a ? a.eligible * c.est_minutes_per_call : 0;
  const typicalMinutes = a ? Math.ceil(a.eligible * 0.4 * 2) : 0;
  const firstBatch = a ? Math.min(a.eligible, data.batch_size) * c.est_minutes_per_call : 0;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="small">
            <Link href="/app/campaigns">← Campaigns</Link>
          </div>
          <h1>{c.name}</h1>
          <div className="row">
            <span className={`badge ${CAMPAIGN_STATUS_COLOR[c.status] ?? ''}`}>{c.status}</span>
            <span className="small muted">
              {c.agent_name} · {c.purpose} · {c.window_start}–{c.window_end} ·{' '}
              {c.days_of_week.map((d) => DAY_LABELS[d]).join(', ')}
            </span>
          </div>
        </div>
        {manage ? (
          <div className="row">
            {['running', 'scheduled'].includes(c.status) ? (
              <button
                className="btn secondary"
                onClick={() => act('pause', 'Paused. Calls already in progress will finish.')}
              >
                Pause
              </button>
            ) : null}
            {c.status === 'paused' ? (
              <button className="btn" onClick={() => act('resume', 'Resumed.')}>
                Resume
              </button>
            ) : null}
            {['running', 'scheduled', 'paused'].includes(c.status) ? (
              <button className="btn danger" onClick={() => setStopping(true)}>
                Stop
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="stack" style={{ marginBottom: '1rem' }}>
        <Alert kind="error">{error}</Alert>
        <Alert kind="success">{notice}</Alert>
        {c.status === 'running' && c.blocked_reason ? (
          <Alert kind="warning">{BLOCKED_REASON[c.blocked_reason] ?? c.blocked_reason}</Alert>
        ) : null}
        {c.stop_reason ? <Alert>{c.stop_reason}</Alert> : null}
      </div>

      {c.status === 'draft' && a ? (
        <div className="card stack">
          <h2>Review and launch</h2>
          <dl className="details">
            <dt>People in the lists</dt>
            <dd>{a.total}</dd>
            <dt>Will be called</dt>
            <dd>
              <strong>{a.eligible}</strong>
            </dd>
            <dt>Skipped</dt>
            <dd>
              {a.opted_out + a.suppressed + a.withdrawn} (opted out {a.opted_out}, do-not-call{' '}
              {a.suppressed}, consent withdrawn {a.withdrawn})
            </dd>
            <dt>Estimated minutes</dt>
            <dd>
              about {formatMinutes(typicalMinutes)} (≈ {formatINR(typicalMinutes * 500)}), at most{' '}
              {formatMinutes(worstMinutes)} if everyone answers
            </dd>
            <dt>Your balance</dt>
            <dd>{formatMinutes(data.wallet_minutes)} minutes</dd>
          </dl>
          {data.wallet_minutes < firstBatch ? (
            <Alert kind="warning">
              You need at least {firstBatch} minutes to start.{' '}
              <Link href="/app/billing">Buy minutes</Link>
            </Alert>
          ) : data.wallet_minutes < typicalMinutes ? (
            <Alert>
              The campaign pauses automatically if your minutes run out, and continues when you add
              more.
            </Alert>
          ) : null}
          <label className="check">
            <input
              type="checkbox"
              checked={accepted}
              onChange={(e) => setAccepted(e.target.checked)}
            />
            <span className="small">{data.compliance.text}</span>
          </label>
          {manage ? (
            <div>
              <button
                className="btn"
                disabled={!accepted || a.eligible === 0}
                onClick={async () => {
                  setError('');
                  try {
                    const res = await api<{ status: string; recipients: number }>(
                      `/orgs/${org.id}/campaigns/${id}/launch`,
                      {
                        method: 'POST',
                        body: {
                          accept_compliance: true,
                          compliance_version: data.compliance.version,
                        },
                      },
                    );
                    setNotice(
                      res.status === 'scheduled'
                        ? 'Scheduled.'
                        : `Launched: calling ${res.recipients} people.`,
                    );
                    await load();
                  } catch (err) {
                    setError(errorMessage(err));
                  }
                }}
              >
                Launch campaign
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {c.status !== 'draft' ? (
        <>
          <div className="cards">
            {[
              ['Answered', data.progress.counts.answered ?? 0],
              ['No answer', data.progress.counts.no_answer ?? 0],
              ['Busy', data.progress.counts.busy ?? 0],
              [
                'Failed',
                (data.progress.counts.failed ?? 0) + (data.progress.counts.no_result ?? 0),
              ],
              ['Minutes used', data.progress.minutes_used],
            ].map(([label, value]) => (
              <div key={label} className="card kpi">
                <div className="label">{label}</div>
                <div className="value">{value}</div>
              </div>
            ))}
          </div>
          <div className="card stack">
            <ProgressBar progress={data.progress} />
            {data.progress.current_batch ? (
              <div className="small muted">
                Current batch: {data.progress.current_batch.provider_dispatched ?? 0} of{' '}
                {data.progress.current_batch.numbers_count} dialled
              </div>
            ) : null}
            <div className="small muted">
              Started {formatDate(c.started_at)}
              {c.completed_at ? ` · Ended ${formatDate(c.completed_at)}` : ''}
            </div>
          </div>
          {can(org.role, 'contacts.view') ? (
            <div className="card stack">
              <div className="row between">
                <h2 style={{ margin: 0 }}>People</h2>
                <select
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  style={{ width: 'auto' }}
                >
                  {RECIPIENT_FILTERS.map((f) => (
                    <option key={f} value={f}>
                      {f ? f.replace('_', ' ') : 'All'}
                    </option>
                  ))}
                </select>
              </div>
              <div className="table-wrap">
                <table>
                  <tbody>
                    {recipients.map((r) => (
                      <tr key={r.phone_e164}>
                        <td>
                          {r.name ?? '—'}
                          <div className="small mono">{r.phone_e164}</div>
                        </td>
                        <td className="small">
                          {r.status.replace('_', ' ')}
                          {r.skip_reason ? (
                            <div className="muted">{r.skip_reason.replace(/_/g, ' ')}</div>
                          ) : null}
                        </td>
                        <td className="small">{r.summary ?? ''}</td>
                        <td>
                          {r.call_id ? (
                            <Link href={`/app/calls/${r.call_id}`}>View call</Link>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {stopping ? (
        <ConfirmDialog
          title="Stop this campaign?"
          message="Calls already in progress will finish. Everyone not yet called is cancelled. This cannot be undone."
          confirmLabel="Stop campaign"
          danger
          onClose={() => setStopping(false)}
          onConfirm={async () => {
            await api(`/orgs/${org.id}/campaigns/${id}/stop`, { method: 'POST' });
            setNotice('Stopped.');
            await load();
          }}
        />
      ) : null}
    </>
  );
}
