'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Field, formatDate } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

export interface VoiceTestRow {
  id: string;
  to_number: string;
  status: string;
  duration_seconds: number | null;
  result: string | null;
  created_at: string;
}

interface LiveCall {
  id: string;
  status: string;
  to_number: string;
  ended_at: string | null;
  duration_seconds: number | null;
  transcript: { role: 'agent' | 'caller'; text: string }[];
  outcome: { result?: string; notes?: string | null; answers?: Record<string, string> } | null;
  billed_minutes: number | null;
  summary: string | null;
}

export const VOICE_STATUS: Record<string, string> = {
  queued: 'Starting…',
  dialing: 'Calling…',
  ringing: 'Ringing…',
  in_progress: 'On the call',
  completed: 'Ended',
  no_answer: 'Not answered',
  voicemail: 'Not answered',
  busy: 'Busy',
  failed: 'Could not call',
  canceled: 'Cancelled',
};
const RESULT_LABEL: Record<string, string> = {
  interested: 'Interested',
  not_interested: 'Not interested',
  callback_requested: 'Asked for a callback',
  do_not_call: 'Asked not to be called',
  wrong_number: 'Wrong number',
  completed: 'Completed',
  other: 'Other',
};

const duration = (s: number | null) =>
  s == null ? '—' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/**
 * "Call me": rings the customer's own phone with their agent and shows the conversation live,
 * as it happens, then the result.
 */
export function VoiceTestPanel(props: {
  orgId: string;
  agentId: string;
  hasDraft: boolean;
  hasLive: boolean;
  canTest: boolean;
  history: VoiceTestRow[];
  onDone: () => void;
}) {
  const { orgId, agentId, hasDraft, hasLive, canTest, history, onDone } = props;
  const [number, setNumber] = useState('');
  const [name, setName] = useState('');
  const [version, setVersion] = useState<'draft' | 'live'>(hasDraft ? 'draft' : 'live');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [callId, setCallId] = useState<string | null>(
    () =>
      history.find((h) => ['queued', 'dialing', 'ringing', 'in_progress'].includes(h.status))?.id ??
      null,
  );
  const [call, setCall] = useState<LiveCall>();
  const endRef = useRef<HTMLDivElement>(null);

  const poll = useCallback(async () => {
    if (!callId) return;
    try {
      const { call: c } = await api<{ call: LiveCall }>(`/orgs/${orgId}/voice-calls/${callId}`);
      setCall(c);
    } catch {
      // Keep polling; a blip shouldn't end the view.
    }
  }, [orgId, callId]);

  // Poll quickly while the call is live, and once more after it ends (for billing).
  const finished = Boolean(call?.ended_at) && call?.billed_minutes != null;
  useEffect(() => {
    if (!callId || finished) return;
    void poll();
    const t = setInterval(() => void poll(), 1500);
    return () => clearInterval(t);
  }, [callId, finished, poll]);
  useEffect(() => {
    if (finished) onDone();
  }, [finished, onDone]);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest' });
  }, [call?.transcript.length]);

  const live = Boolean(callId) && !call?.ended_at;

  return (
    <div className="card stack">
      <h2 style={{ margin: 0 }}>Test call</h2>
      <p className="small muted">
        Call your own phone and talk to the agent. You see the conversation here as it happens.
        Answered test calls use minutes from your wallet (up to 3 minutes per call).
      </p>
      <Alert kind="error">{error}</Alert>
      {canTest ? (
        <form
          className="row"
          style={{ flexWrap: 'wrap' }}
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError('');
            try {
              const r = await api<{ voice_call_id: string }>(
                `/orgs/${orgId}/agents/${agentId}/voice-test`,
                {
                  method: 'POST',
                  body: {
                    to_number: number,
                    version,
                    ...(name.trim() ? { name: name.trim() } : {}),
                  },
                },
              );
              setCall(undefined);
              setCallId(r.voice_call_id);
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
              inputMode="tel"
              required
            />
          </Field>
          <Field label="Your name (optional)">
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
          </Field>
          {hasDraft && hasLive ? (
            <Field label="Version">
              <select
                value={version}
                onChange={(e) => setVersion(e.target.value as 'draft' | 'live')}
              >
                <option value="draft">Unpublished changes</option>
                <option value="live">Live version</option>
              </select>
            </Field>
          ) : null}
          <button className="btn" disabled={busy || live} style={{ alignSelf: 'flex-end' }}>
            {live ? 'Calling…' : 'Call me'}
          </button>
        </form>
      ) : null}

      {callId ? (
        <div className="stack" aria-live="polite">
          <div className="row between">
            <strong>{VOICE_STATUS[call?.status ?? 'queued'] ?? call?.status}</strong>
            <span className="small muted">
              {call?.ended_at
                ? `${duration(call.duration_seconds)}${call.billed_minutes ? ` · ${call.billed_minutes} min used` : ''}`
                : call?.status === 'ringing'
                  ? 'Answer your phone'
                  : ''}
            </span>
          </div>
          {call?.transcript.length ? (
            <div
              className="stack"
              style={{ maxHeight: 360, overflowY: 'auto', gap: '0.5rem', padding: '0.25rem' }}
            >
              {call.transcript.map((t, i) => (
                <div
                  key={i}
                  style={{
                    alignSelf: t.role === 'agent' ? 'flex-start' : 'flex-end',
                    maxWidth: '80%',
                    padding: '0.5rem 0.75rem',
                    borderRadius: 12,
                    background: t.role === 'agent' ? 'var(--surface-2)' : 'var(--accent-soft)',
                  }}
                >
                  <div className="small muted">{t.role === 'agent' ? 'Agent' : 'You'}</div>
                  <div>{t.text}</div>
                </div>
              ))}
              <div ref={endRef} />
            </div>
          ) : null}
          {call?.ended_at && call.outcome ? (
            <dl className="details">
              {call.summary ? (
                <>
                  <dt>Summary</dt>
                  <dd>{call.summary}</dd>
                </>
              ) : null}
              {call.outcome.result ? (
                <>
                  <dt>Result</dt>
                  <dd>{RESULT_LABEL[call.outcome.result] ?? call.outcome.result}</dd>
                </>
              ) : null}
              {call.outcome.notes ? (
                <>
                  <dt>Notes</dt>
                  <dd>{call.outcome.notes}</dd>
                </>
              ) : null}
              {Object.entries(call.outcome.answers ?? {}).map(([k, v]) => (
                <span key={k} style={{ display: 'contents' }}>
                  <dt>{k.replace(/_/g, ' ')}</dt>
                  <dd>{v}</dd>
                </span>
              ))}
            </dl>
          ) : null}
        </div>
      ) : null}

      {history.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Number</th>
                <th>Status</th>
                <th>Duration</th>
                <th>Result</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.id}>
                  <td className="small">{formatDate(h.created_at)}</td>
                  <td className="small">{h.to_number}</td>
                  <td className="small">{VOICE_STATUS[h.status] ?? h.status}</td>
                  <td className="small">{duration(h.duration_seconds)}</td>
                  <td className="small">{h.result ? (RESULT_LABEL[h.result] ?? h.result) : '—'}</td>
                  <td>
                    <button
                      className="btn ghost small"
                      onClick={() => {
                        setCall(undefined);
                        setCallId(h.id);
                      }}
                    >
                      View
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
