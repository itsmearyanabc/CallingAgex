'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useApp } from '@/components/app-context';
import { Alert, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Detail {
  call: {
    id: string;
    to_number: string;
    status: string;
    duration_seconds: number | null;
    billed_minutes: number;
    provider_created_at: string;
    summary: string | null;
    transcript: string | null;
    transcript_state: string;
    transcript_hidden: boolean;
    campaign_id: string | null;
    campaign_name: string | null;
    agent_name: string | null;
    contact_name: string | null;
  };
  opted_out: boolean;
}

/** Splits "Agent: …" / "Customer: …" lines into speaker turns; falls back to plain text. */
function turns(transcript: string): { speaker: string | null; text: string }[] {
  const lines = transcript.split(/\r?\n/).filter((l) => l.trim());
  const parsed = lines.map((line) => {
    const m = /^([A-Za-z][A-Za-z ]{0,20}):\s*(.*)$/.exec(line);
    return m ? { speaker: m[1]!, text: m[2]! } : { speaker: null, text: line };
  });
  return parsed.some((p) => p.speaker) ? parsed : [{ speaker: null, text: transcript }];
}

export default function CallDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { org } = useApp();
  const [data, setData] = useState<Detail>();
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setData(await api<Detail>(`/orgs/${org.id}/calls/${id}`));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [org.id, id]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!data) return error ? <Alert kind="error">{error}</Alert> : <Spinner />;
  const c = data.call;
  const dur =
    c.duration_seconds == null
      ? '—'
      : `${Math.floor(c.duration_seconds / 60)}:${String(c.duration_seconds % 60).padStart(2, '0')}`;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="small">
            <Link href="/app/calls">← Calls</Link>
          </div>
          <h1>{c.contact_name ?? c.to_number}</h1>
          <div className="small muted">
            {c.to_number} · {c.status.replace('_', ' ')} · {dur} talk · {c.billed_minutes} min
            billed · {formatDate(c.provider_created_at)}
          </div>
        </div>
        {data.opted_out ? (
          <span className="badge red">Do not call</span>
        ) : (
          <button
            className="btn secondary"
            onClick={async () => {
              await api(`/orgs/${org.id}/calls/${id}/opt-out`, { method: 'POST' }).catch((err) =>
                setError(errorMessage(err)),
              );
              await load();
            }}
          >
            Mark “do not call”
          </button>
        )}
      </div>
      <Alert kind="error">{error}</Alert>
      <div className="card">
        <dl className="details">
          <dt>Agent</dt>
          <dd>{c.agent_name ?? '—'}</dd>
          <dt>Campaign</dt>
          <dd>
            {c.campaign_id ? (
              <Link href={`/app/campaigns/${c.campaign_id}`}>{c.campaign_name}</Link>
            ) : (
              '—'
            )}
          </dd>
          <dt>Summary</dt>
          <dd>{c.summary ?? '—'}</dd>
        </dl>
      </div>
      <div className="card stack">
        <h2>Transcript</h2>
        {c.transcript_hidden ? (
          <p className="muted">Your organization limits who can read transcripts.</p>
        ) : c.transcript ? (
          <div className="stack" style={{ gap: '0.5rem' }}>
            {turns(c.transcript).map((t, i) => (
              <div key={i} className="small">
                {t.speaker ? <strong>{t.speaker}: </strong> : null}
                <span style={{ whiteSpace: 'pre-wrap' }}>{t.text}</span>
              </div>
            ))}
          </div>
        ) : c.transcript_state === 'pending' ? (
          <p className="muted">The transcript is being prepared…</p>
        ) : c.transcript_state === 'purged' ? (
          <p className="muted">Removed after your retention period.</p>
        ) : (
          <p className="muted">No transcript for this call.</p>
        )}
      </div>
    </>
  );
}
