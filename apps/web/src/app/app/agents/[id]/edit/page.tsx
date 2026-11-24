'use client';

import type { AgentConfig } from '@agex/shared/agents';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { AgentBuilder, type FieldError } from '@/components/agent-builder';
import { useApp } from '@/components/app-context';
import { Alert, Spinner } from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';

interface Detail {
  agent: { display_name: string; status: string };
  draft_version_id: string | null;
  versions: { id: string; config: AgentConfig; status: string }[];
}

export default function EditAgentPage() {
  const { id } = useParams<{ id: string }>();
  const { org } = useApp();
  const router = useRouter();
  const [initial, setInitial] = useState<AgentConfig>();
  const [errors, setErrors] = useState<FieldError[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Detail>(`/orgs/${org.id}/agents/${id}`)
      .then((d) => {
        // Edit the open draft, else start from the newest version.
        const draft = d.versions.find((v) => v.id === d.draft_version_id);
        setInitial((draft ?? d.versions[0])?.config);
      })
      .catch((err) => setError(errorMessage(err)));
  }, [org.id, id]);

  if (error && !initial) return <Alert kind="error">{error}</Alert>;
  if (!initial) return <Spinner />;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="small">
            <Link href={`/app/agents/${id}`}>← Back to agent</Link>
          </div>
          <h1>Edit {initial.display_name}</h1>
          <p className="muted small">
            If the agent is live, it keeps working with the current version until your changes are
            set up.
          </p>
        </div>
      </div>
      <AgentBuilder
        initial={initial}
        errors={errors}
        busy={busy}
        onSave={async (config, submit) => {
          setBusy(true);
          setErrors([]);
          setError('');
          try {
            await api(`/orgs/${org.id}/agents/${id}/draft`, { method: 'PATCH', body: { config } });
            if (submit) await api(`/orgs/${org.id}/agents/${id}/submit`, { method: 'POST' });
            router.replace(`/app/agents/${id}${submit ? '' : '?saved=1'}`);
          } catch (err) {
            if (err instanceof ApiError && Array.isArray(err.details))
              setErrors(err.details as FieldError[]);
            setError(errorMessage(err));
            setBusy(false);
          }
        }}
      />
      {error ? (
        <div style={{ marginTop: '1rem' }}>
          <Alert kind="error">{error}</Alert>
        </div>
      ) : null}
    </>
  );
}
