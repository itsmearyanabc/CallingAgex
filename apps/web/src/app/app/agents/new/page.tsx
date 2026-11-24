'use client';

import { defaultDisclosure, USE_CASE_LABELS, type AgentConfig } from '@agex/shared/agents';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { AgentBuilder, type FieldError } from '@/components/agent-builder';
import { useApp } from '@/components/app-context';
import { Alert, Spinner } from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';

interface Template {
  id: string;
  use_case: string;
  language: string;
  name: string;
  description: string | null;
  config: Partial<AgentConfig>;
}

/** Fills {company} placeholders in template text with the organization name. */
function personalize(value: unknown, company: string): unknown {
  if (typeof value === 'string') return value.replaceAll('{company}', company);
  if (Array.isArray(value)) return value.map((v) => personalize(v, company));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, personalize(v, company)]));
  }
  return value;
}

export default function NewAgentPage() {
  const { org } = useApp();
  const router = useRouter();
  const [templates, setTemplates] = useState<Template[]>();
  const [initial, setInitial] = useState<AgentConfig | null>(null);
  const [errors, setErrors] = useState<FieldError[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ templates: Template[] }>(`/orgs/${org.id}/agent-templates`)
      .then((d) => setTemplates(d.templates))
      .catch((err) => setError(errorMessage(err)));
  }, [org.id]);

  const start = (template: Template | null) => {
    const base: AgentConfig = {
      display_name: template ? template.name : 'My agent',
      use_case: 'custom',
      language: 'hinglish',
      voice_gender: 'female',
      company_name: org.name,
      ai_disclosure: defaultDisclosure(org.name),
    };
    setInitial({
      ...base,
      ...(template ? (personalize(template.config, org.name) as Partial<AgentConfig>) : {}),
    } as AgentConfig);
  };

  if (error) return <Alert kind="error">{error}</Alert>;
  if (!templates) return <Spinner />;

  if (!initial) {
    return (
      <>
        <div className="page-head">
          <div>
            <h1>New agent</h1>
            <p className="muted">Start from a template and adjust it, or start from scratch.</p>
          </div>
        </div>
        <div className="cards">
          {templates.map((t) => (
            <button
              key={t.id}
              className="card stack"
              style={{ textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'inherit' }}
              onClick={() => start(t)}
            >
              <h3 style={{ margin: 0 }}>{t.name}</h3>
              <div className="small muted">
                {USE_CASE_LABELS[t.use_case as keyof typeof USE_CASE_LABELS] ?? t.use_case} ·{' '}
                {t.language}
              </div>
              <div className="small">{t.description}</div>
            </button>
          ))}
          <button
            className="card stack"
            style={{ textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'inherit' }}
            onClick={() => start(null)}
          >
            <h3 style={{ margin: 0 }}>Start from scratch</h3>
            <div className="small muted">Write your own script</div>
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="page-head">
        <h1>New agent</h1>
      </div>
      <AgentBuilder
        initial={initial}
        errors={errors}
        busy={busy}
        onSave={async (config, submit) => {
          setBusy(true);
          setErrors([]);
          setError('');
          let agentId: string | null = null;
          try {
            const res = await api<{ agent: { id: string } }>(`/orgs/${org.id}/agents`, {
              method: 'POST',
              body: { config },
            });
            agentId = res.agent.id;
            if (submit) await api(`/orgs/${org.id}/agents/${agentId}/submit`, { method: 'POST' });
            router.replace(`/app/agents/${agentId}${submit ? '' : '?saved=1'}`);
          } catch (err) {
            if (err instanceof ApiError && Array.isArray(err.details))
              setErrors(err.details as FieldError[]);
            setError(errorMessage(err));
            setBusy(false);
            // The draft was saved even if submitting failed: continue editing it.
            if (agentId) router.replace(`/app/agents/${agentId}/edit`);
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
