'use client';

import { USE_CASE_LABELS, type AgentConfig } from '@agex/shared/agents';
import { can } from '@agex/shared/permissions';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { AGENT_STATUS } from '@/components/agent-builder';
import { useApp } from '@/components/app-context';
import { VoiceTestPanel, type VoiceTestRow } from '@/components/voice-test-panel';
import { Alert, ConfirmDialog, Field, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface TestCall {
  id: string;
  to_number: string;
  recipient_name: string | null;
  status: string;
  error_code: string | null;
  call_status: string | null;
  duration_seconds: number | null;
  billed_minutes: number;
  summary: string | null;
  transcript: string | null;
  created_at: string;
}
interface Detail {
  agent: {
    id: string;
    display_name: string;
    status: string;
    paused_reason: string | null;
    config: AgentConfig;
    pending_status: string | null;
    pending_note: string | null;
    voice_state: string | null;
    phone_number: string | null;
  };
  live_version_id: string | null;
  pending_version_id: string | null;
  draft_version_id: string | null;
  versions: {
    id: string;
    version_no: number;
    status: string;
    submitted_at: string | null;
    applied_at: string | null;
    created_at: string;
  }[];
  test_calls: TestCall[];
  /** Our own voice engine is on: publish instantly and test with live transcripts. */
  self_serve?: boolean;
  voice_tests?: VoiceTestRow[];
}

const TEST_CALL_LABEL: Record<string, string> = {
  requested: 'Calling…',
  sent: 'Calling…',
  completed: 'Done',
  no_result: 'No result',
  failed: 'Could not call',
};
const ERROR_LABEL: Record<string, string> = {
  agent_busy: 'The agent is busy with a campaign.',
  platform_paused: 'Calling is temporarily paused.',
  pool_empty: 'Calling is temporarily unavailable.',
};

function AgentDetail() {
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const router = useRouter();
  const { org } = useApp();
  const [data, setData] = useState<Detail>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(params.get('saved') ? 'Draft saved.' : '');
  const [number, setNumber] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [openTranscript, setOpenTranscript] = useState<string | null>(null);
  const canManage = can(org.role, 'agents.manage') && org.status === 'active';
  const canTest = can(org.role, 'agents.test_call') && org.status === 'active';

  const load = useCallback(async () => {
    try {
      setData(await api<Detail>(`/orgs/${org.id}/agents/${id}`));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [org.id, id]);
  useEffect(() => {
    void load();
  }, [load]);

  // Refresh while a test call is in progress.
  const calling = data?.test_calls.some((t) => t.status === 'requested' || t.status === 'sent');
  useEffect(() => {
    if (!calling) return;
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [calling, load]);

  const act = async (path: string, success: string) => {
    setError('');
    setNotice('');
    try {
      await api(`/orgs/${org.id}/agents/${id}/${path}`, { method: 'POST' });
      setNotice(success);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  if (!data) return error ? <Alert kind="error">{error}</Alert> : <Spinner />;
  const a = data.agent;
  const status = AGENT_STATUS[a.status] ?? AGENT_STATUS.draft!;
  const isLive = Boolean(data.live_version_id);
  const pendingSubmitted = a.pending_status === 'submitted';
  const selfServe = Boolean(data.self_serve);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="small">
            <Link href="/app/agents">← AI agents</Link>
          </div>
          <h1>{a.display_name}</h1>
          <div className="row">
            <span className={`badge ${status.color}`}>{status.label}</span>
            <span className="small muted">
              {USE_CASE_LABELS[a.config.use_case]} · {a.config.language} · {a.config.voice_gender}{' '}
              voice
            </span>
          </div>
        </div>
        {canManage ? (
          <div className="row">
            {!pendingSubmitted && a.pending_status !== 'in_setup' ? (
              <Link className="btn secondary" href={`/app/agents/${id}/edit`}>
                {data.draft_version_id ? 'Continue editing' : 'Edit'}
              </Link>
            ) : null}
            {data.draft_version_id && selfServe ? (
              <button
                className="btn"
                onClick={() =>
                  act('publish', 'Published. The agent is live and ready for campaigns.')
                }
              >
                {isLive ? 'Publish changes' : 'Publish'}
              </button>
            ) : null}
            {data.draft_version_id && !selfServe ? (
              <button
                className="btn"
                onClick={() => act('submit', 'Submitted. Our team will set it up.')}
              >
                Submit for setup
              </button>
            ) : null}
            {pendingSubmitted ? (
              <button
                className="btn secondary"
                onClick={() => act('withdraw', 'Withdrawn. You can edit it again.')}
              >
                Withdraw
              </button>
            ) : null}
            {isLive && a.status !== 'paused' ? (
              <button className="btn secondary" onClick={() => act('pause', 'Agent paused.')}>
                Pause
              </button>
            ) : null}
            {a.status === 'paused' && a.paused_reason === 'customer' ? (
              <button className="btn secondary" onClick={() => act('resume', 'Agent resumed.')}>
                Resume
              </button>
            ) : null}
            {can(org.role, 'agents.archive') ? (
              <button className="btn ghost" onClick={() => setArchiving(true)}>
                Archive
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="stack" style={{ marginBottom: '1rem' }}>
        <Alert kind="error">{error}</Alert>
        <Alert kind="success">{notice}</Alert>
        {a.pending_status === 'changes_requested' ? (
          <Alert kind="warning">
            <strong>Our team needs a few changes:</strong> {a.pending_note} — Edit the agent and
            submit it again.
          </Alert>
        ) : null}
        {a.status === 'paused' && a.paused_reason === 'platform' ? (
          <Alert kind="warning">
            This agent is temporarily paused by our support team. Please contact support.
          </Alert>
        ) : null}
        {!isLive && !selfServe ? <Alert>{status.help}</Alert> : null}
        {!isLive && selfServe && data.draft_version_id ? (
          <Alert>Try it with a test call, then publish it to use it in campaigns.</Alert>
        ) : null}
      </div>

      {selfServe && (isLive || data.draft_version_id) ? (
        <VoiceTestPanel
          orgId={org.id}
          agentId={id}
          hasDraft={Boolean(data.draft_version_id)}
          hasLive={isLive}
          canTest={canTest && a.status !== 'paused'}
          history={data.voice_tests ?? []}
          onDone={() => void load()}
        />
      ) : null}

      {isLive && !selfServe ? (
        <div className="card stack">
          <div className="row between">
            <h2 style={{ margin: 0 }}>Test call</h2>
            {a.phone_number ? (
              <span className="small muted">Calls come from {a.phone_number}</span>
            ) : null}
          </div>
          <p className="small muted">
            Call your own phone to hear the agent. Answered test calls use minutes from your wallet
            (a 5-minute reserve is held while the call runs).
          </p>
          {canTest && a.status !== 'paused' ? (
            <form
              className="row"
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                setError('');
                try {
                  await api(`/orgs/${org.id}/agents/${id}/test-calls`, {
                    method: 'POST',
                    body: {
                      to_number: number,
                      ...(name.trim() ? { recipient_name: name.trim() } : {}),
                    },
                  });
                  setNotice('Calling now — answer your phone.');
                  await load();
                } catch (err) {
                  setError(errorMessage(err));
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Field label="Your mobile number">
                <input
                  value={number}
                  onChange={(e) => setNumber(e.target.value)}
                  placeholder="98765 43210"
                  required
                />
              </Field>
              <Field label="Your name (optional)">
                <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
              </Field>
              <button className="btn" disabled={busy || calling} style={{ alignSelf: 'flex-end' }}>
                {calling ? 'Calling…' : 'Call me'}
              </button>
            </form>
          ) : null}
          {data.test_calls.length ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Number</th>
                    <th>Result</th>
                    <th>Duration</th>
                    <th>Summary</th>
                  </tr>
                </thead>
                <tbody>
                  {data.test_calls.map((t) => (
                    <tr key={t.id}>
                      <td className="small">{formatDate(t.created_at)}</td>
                      <td className="small">{t.to_number}</td>
                      <td className="small">
                        {TEST_CALL_LABEL[t.status] ?? t.status}
                        {t.call_status ? ` · ${t.call_status.replace('_', ' ')}` : ''}
                        {t.error_code ? (
                          <div className="muted">
                            {ERROR_LABEL[t.error_code] ?? 'Please try again later.'}
                          </div>
                        ) : null}
                      </td>
                      <td className="small">
                        {t.duration_seconds != null
                          ? `${Math.floor(t.duration_seconds / 60)}:${String(t.duration_seconds % 60).padStart(2, '0')}`
                          : '—'}
                        {t.billed_minutes ? (
                          <div className="muted">{t.billed_minutes} min billed</div>
                        ) : null}
                      </td>
                      <td className="small">
                        {t.summary ?? '—'}
                        {t.transcript ? (
                          <div>
                            <button
                              className="btn ghost small"
                              onClick={() =>
                                setOpenTranscript(openTranscript === t.id ? null : t.id)
                              }
                            >
                              {openTranscript === t.id ? 'Hide transcript' : 'Show transcript'}
                            </button>
                            {openTranscript === t.id ? (
                              <pre className="small" style={{ whiteSpace: 'pre-wrap' }}>
                                {t.transcript}
                              </pre>
                            ) : null}
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="card">
        <h2>What the agent says</h2>
        <dl className="details">
          <dt>Greeting</dt>
          <dd>{a.config.greeting ?? '—'}</dd>
          <dt>AI disclosure</dt>
          <dd>{a.config.ai_disclosure ?? '—'}</dd>
          <dt>Goals</dt>
          <dd>{a.config.goals?.join(' · ') ?? '—'}</dd>
          <dt>Questions</dt>
          <dd>{a.config.questions_to_ask?.map((q) => q.question).join(' · ') || '—'}</dd>
          <dt>If asked not to call</dt>
          <dd>{a.config.opt_out_line ?? '—'}</dd>
        </dl>
      </div>

      <div className="card">
        <h2>History</h2>
        <table>
          <tbody>
            {data.versions.map((v) => (
              <tr key={v.id}>
                <td>Version {v.version_no}</td>
                <td>
                  <span className="badge">{v.status.replace('_', ' ')}</span>
                </td>
                <td className="small muted">
                  {v.applied_at
                    ? `Live since ${formatDate(v.applied_at)}`
                    : v.submitted_at
                      ? `Submitted ${formatDate(v.submitted_at)}`
                      : `Created ${formatDate(v.created_at)}`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {archiving ? (
        <ConfirmDialog
          title={`Archive ${a.display_name}?`}
          message="The agent stops calling and disappears from your list. Call history is kept."
          confirmLabel="Archive"
          danger
          onClose={() => setArchiving(false)}
          onConfirm={async () => {
            await api(`/orgs/${org.id}/agents/${id}/archive`, { method: 'POST' });
            router.replace('/app/agents');
          }}
        />
      ) : null}
    </>
  );
}

export default function AgentDetailPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <AgentDetail />
    </Suspense>
  );
}
