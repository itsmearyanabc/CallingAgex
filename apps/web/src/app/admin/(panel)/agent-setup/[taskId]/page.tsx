'use client';

import { USE_CASE_LABELS, type AgentConfig } from '@agex/shared/agents';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useStaff } from '@/components/admin-context';
import {
  Alert,
  Badge,
  ConfirmDialog,
  CopyButton,
  Field,
  formatDate,
  Spinner,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface TaskDetail {
  task: {
    id: string;
    kind: 'new_agent' | 'update';
    status: string;
    due_at: string;
    checklist: Record<string, boolean>;
    internal_notes: string | null;
    assignee_email: string | null;
  };
  agent: { id: string; display_name: string; status: string };
  version: { version_no: number; status: string; config: AgentConfig; staff_note: string | null };
  live_version: { version_no: number } | null;
  changes: { field: string; before: unknown; after: unknown }[] | null;
  organization: { id: string; name: string };
  link: {
    external_agent_id: string;
    name: string | null;
    state: string | null;
    phone_number: string | null;
    verified_at: string | null;
    missing_since: string | null;
  } | null;
  test_calls: {
    id: string;
    to_number: string;
    status: string;
    call_status: string | null;
    duration_seconds: number | null;
    summary: string | null;
    is_staff_test: boolean;
    created_at: string;
  }[];
  checklist_items: string[];
}

const CHECKLIST_LABELS: Record<string, string> = {
  studio_created: 'Agent created and published in the voice studio',
  language_voice_match: 'Language and voice match the request',
  disclosure_included: 'AI disclosure is spoken at the start',
  opt_out_included: '“Don’t call me again” is handled',
  script_reviewed: 'Script reviewed (no misleading claims, impersonation or prohibited use)',
  staff_test_call_ok: 'Staff test call sounded right',
};

/** Plain-text version of the config, for pasting into the studio. */
function asText(c: AgentConfig): string {
  const lines: string[] = [
    `Agent: ${c.display_name}${c.agent_persona_name ? ` (speaks as ${c.agent_persona_name})` : ''}`,
    `Use case: ${USE_CASE_LABELS[c.use_case]} · Language: ${c.language} · Voice: ${c.voice_gender}`,
    '',
    `Company: ${c.company_name ?? ''}`,
    c.company_description ? `About: ${c.company_description}` : '',
    c.products_services ? `Products/services: ${c.products_services}` : '',
    '',
    `Greeting: ${c.greeting ?? ''}`,
    `AI disclosure: ${c.ai_disclosure ?? ''}`,
    '',
    `Instructions:\n${c.instructions ?? ''}`,
    '',
    `Goals:\n${(c.goals ?? []).map((g) => `- ${g}`).join('\n')}`,
  ];
  if (c.questions_to_ask?.length) {
    lines.push(
      '',
      `Questions:\n${c.questions_to_ask.map((q) => `- ${q.question} [${q.field_key}: ${q.type}${q.choices ? ` = ${q.choices.join('/')}` : ''}]`).join('\n')}`,
    );
  }
  if (c.faqs?.length)
    lines.push('', `FAQs:\n${c.faqs.map((f) => `Q: ${f.q}\nA: ${f.a}`).join('\n')}`);
  if (c.objection_handling?.length) {
    lines.push(
      '',
      `Objections:\n${c.objection_handling.map((o) => `If: ${o.objection}\nSay: ${o.response}`).join('\n')}`,
    );
  }
  if (c.do_not_say?.length)
    lines.push('', `Never say:\n${c.do_not_say.map((d) => `- ${d}`).join('\n')}`);
  lines.push('', `Closing: ${c.closing_line ?? ''}`, `Opt-out: ${c.opt_out_line ?? ''}`);
  if (c.notes_for_setup_team) lines.push('', `Customer notes: ${c.notes_for_setup_team}`);
  return lines.filter((l, i, arr) => !(l === '' && arr[i - 1] === '')).join('\n');
}

function Row({ label, value }: { label: string; value: string | undefined }) {
  if (!value) return null;
  return (
    <>
      <dt>{label}</dt>
      <dd className="row" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
        <span style={{ whiteSpace: 'pre-wrap', flex: 1 }}>{value}</span>
        <CopyButton text={value} />
      </dd>
    </>
  );
}

export default function AgentSetupTaskPage() {
  const { taskId } = useParams<{ taskId: string }>();
  const staff = useStaff();
  const [data, setData] = useState<TaskDetail>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [externalId, setExternalId] = useState('');
  const [testNumber, setTestNumber] = useState('');
  const [notes, setNotes] = useState('');
  const [dialog, setDialog] = useState<'changes' | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await api<TaskDetail>(`/admin/agent-setup/${taskId}`);
      setData(d);
      setNotes(d.task.internal_notes ?? '');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [taskId]);
  useEffect(() => {
    void load();
  }, [load]);

  // Poll while the link is being verified or a staff test call is running.
  const waiting =
    (data?.link && !data.link.verified_at && !data.link.missing_since) ||
    data?.test_calls.some((t) => t.status === 'requested' || t.status === 'sent');
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => void load(), 4000);
    return () => clearInterval(t);
  }, [waiting, load]);

  const run = async (fn: () => Promise<unknown>, success: string) => {
    setError('');
    setNotice('');
    try {
      await fn();
      setNotice(success);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  if (!data) return error ? <Alert kind="error">{error}</Alert> : <Spinner />;
  const { task, version, link } = data;
  const c = version.config;
  const active = ['open', 'in_progress', 'waiting_customer'].includes(task.status);
  const canLink = staff.can('agents.link');
  const allTicked = data.checklist_items.every((k) => task.checklist[k]);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="small">
            <Link href="/admin/agent-setup">← Agent setup</Link>
          </div>
          <h1>
            {data.agent.display_name} <span className="muted small">v{version.version_no}</span>
          </h1>
          <div className="row">
            <Badge value={task.kind === 'update' ? 'update' : 'new agent'} />
            <Badge value={task.status} />
            <Link className="small" href={`/admin/orgs/${data.organization.id}`}>
              {data.organization.name}
            </Link>
            <span className="small muted">Due {formatDate(task.due_at)}</span>
          </div>
        </div>
        {active ? (
          <div className="row">
            {task.status === 'open' || task.status === 'waiting_customer' ? (
              <button
                className="btn secondary"
                onClick={() =>
                  run(
                    () => api(`/admin/agent-setup/${taskId}/claim`, { method: 'POST' }),
                    'Assigned to you.',
                  )
                }
              >
                {task.status === 'open' ? 'Start setup' : 'Resume setup'}
              </button>
            ) : null}
            <button className="btn secondary" onClick={() => setDialog('changes')}>
              Ask for changes
            </button>
            {canLink ? (
              <button
                className="btn"
                disabled={!allTicked || !link?.verified_at || link.state !== 'live'}
                onClick={() =>
                  run(
                    () => api(`/admin/agent-setup/${taskId}/complete`, { method: 'POST' }),
                    'Done — the agent is live for the customer.',
                  )
                }
              >
                {task.kind === 'update' ? 'Mark update applied' : 'Make live'}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="stack" style={{ marginBottom: '1rem' }}>
        <Alert kind="error">{error}</Alert>
        <Alert kind="success">{notice}</Alert>
        {version.staff_note ? (
          <Alert kind="warning">Changes requested: {version.staff_note}</Alert>
        ) : null}
      </div>

      {data.changes ? (
        <div className="card">
          <h2>What changed since the live version (v{data.live_version?.version_no})</h2>
          {data.changes.length === 0 ? (
            <div className="muted">No changes.</div>
          ) : (
            <table>
              <tbody>
                {data.changes.map((ch) => (
                  <tr key={ch.field}>
                    <td className="mono small">{ch.field}</td>
                    <td
                      className="small"
                      style={{ textDecoration: 'line-through', color: 'var(--muted)' }}
                    >
                      {typeof ch.before === 'string' ? ch.before : JSON.stringify(ch.before)}
                    </td>
                    <td className="small">
                      {typeof ch.after === 'string' ? ch.after : JSON.stringify(ch.after)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : null}

      <div className="card stack">
        <div className="row between">
          <h2 style={{ margin: 0 }}>Configuration to recreate in the studio</h2>
          <CopyButton text={asText(c)} />
        </div>
        <dl className="details">
          <Row label="Agent name" value={c.display_name} />
          <Row label="Speaks as" value={c.agent_persona_name} />
          <Row label="Use case" value={USE_CASE_LABELS[c.use_case]} />
          <Row label="Language / voice" value={`${c.language} · ${c.voice_gender}`} />
          <Row label="Company" value={c.company_name} />
          <Row label="About" value={c.company_description} />
          <Row label="Products / services" value={c.products_services} />
          <Row label="Greeting" value={c.greeting} />
          <Row label="AI disclosure" value={c.ai_disclosure} />
          <Row label="Instructions" value={c.instructions} />
          <Row label="Goals" value={c.goals?.map((g) => `• ${g}`).join('\n')} />
          <Row
            label="Questions"
            value={c.questions_to_ask
              ?.map(
                (q) =>
                  `• ${q.question} [${q.field_key}: ${q.type}${q.choices ? ` = ${q.choices.join('/')}` : ''}]`,
              )
              .join('\n')}
          />
          <Row label="FAQs" value={c.faqs?.map((f) => `Q: ${f.q}\nA: ${f.a}`).join('\n\n')} />
          <Row
            label="Objections"
            value={c.objection_handling
              ?.map((o) => `If: ${o.objection}\nSay: ${o.response}`)
              .join('\n\n')}
          />
          <Row label="Never say" value={c.do_not_say?.map((d) => `• ${d}`).join('\n')} />
          <Row label="Closing" value={c.closing_line} />
          <Row label="Opt-out" value={c.opt_out_line} />
          <Row label="Customer notes" value={c.notes_for_setup_team} />
        </dl>
      </div>

      <div className="card stack">
        <h2>Voice agent link</h2>
        {link ? (
          <dl className="details">
            <dt>Studio agent ID</dt>
            <dd className="mono">{link.external_agent_id}</dd>
            <dt>Verification</dt>
            <dd>
              {link.missing_since ? (
                <span style={{ color: 'var(--danger)' }}>
                  Not found in the studio — check the ID
                </span>
              ) : link.verified_at ? (
                <>Verified {formatDate(link.verified_at)}</>
              ) : (
                <span className="muted">Checking with the voice provider…</span>
              )}
            </dd>
            <dt>Studio name / state</dt>
            <dd>
              {link.name ?? '—'} {link.state ? <Badge value={link.state} /> : null}
            </dd>
            <dt>Caller number</dt>
            <dd>{link.phone_number ?? '—'}</dd>
          </dl>
        ) : canLink && active ? (
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              void run(
                () =>
                  api(`/admin/agent-setup/${taskId}/link`, {
                    method: 'POST',
                    body: { external_agent_id: externalId.trim() },
                  }),
                'Linked. Verifying with the voice provider…',
              );
            }}
          >
            <Field label="Agent ID from the voice studio">
              <input value={externalId} onChange={(e) => setExternalId(e.target.value)} required />
            </Field>
            <button className="btn" style={{ alignSelf: 'flex-end' }}>
              Link
            </button>
          </form>
        ) : (
          <p className="muted">
            Not linked yet{canLink ? '' : ' (an admin links the studio agent)'}.
          </p>
        )}
      </div>

      {link?.verified_at ? (
        <div className="card stack">
          <h2>Staff test call (free)</h2>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              void run(
                () =>
                  api(`/admin/agents/${data.agent.id}/test-calls`, {
                    method: 'POST',
                    body: { to_number: testNumber },
                  }),
                'Calling…',
              );
            }}
          >
            <Field label="Your number">
              <input value={testNumber} onChange={(e) => setTestNumber(e.target.value)} required />
            </Field>
            <button className="btn secondary" style={{ alignSelf: 'flex-end' }}>
              Call me
            </button>
          </form>
          {data.test_calls.length ? (
            <table>
              <tbody>
                {data.test_calls.map((t) => (
                  <tr key={t.id}>
                    <td className="small">{formatDate(t.created_at)}</td>
                    <td className="small">{t.to_number}</td>
                    <td className="small">
                      {t.status}
                      {t.call_status ? ` · ${t.call_status}` : ''}{' '}
                      {t.is_staff_test ? <Badge value="staff" /> : null}
                    </td>
                    <td className="small">{t.summary ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </div>
      ) : null}

      <div className="card stack">
        <h2>Checklist</h2>
        {data.checklist_items.map((item) => (
          <label key={item} className="check">
            <input
              type="checkbox"
              disabled={!active}
              checked={Boolean(task.checklist[item])}
              onChange={(e) =>
                void run(
                  () =>
                    api(`/admin/agent-setup/${taskId}`, {
                      method: 'PATCH',
                      body: { checklist: { [item]: e.target.checked } },
                    }),
                  'Checklist saved.',
                )
              }
            />
            <span>{CHECKLIST_LABELS[item] ?? item}</span>
          </label>
        ))}
        <Field label="Internal notes (staff only)">
          <textarea
            rows={3}
            value={notes}
            disabled={!active}
            onChange={(e) => setNotes(e.target.value)}
          />
        </Field>
        {active ? (
          <div>
            <button
              className="btn secondary small"
              onClick={() =>
                run(
                  () =>
                    api(`/admin/agent-setup/${taskId}`, {
                      method: 'PATCH',
                      body: { internal_notes: notes || null },
                    }),
                  'Notes saved.',
                )
              }
            >
              Save notes
            </button>
          </div>
        ) : null}
      </div>

      {dialog === 'changes' ? (
        <ConfirmDialog
          title="Ask the customer for changes"
          message="The customer sees your note on their agent page and can edit and resubmit."
          confirmLabel="Send to customer"
          requireReason
          onClose={() => setDialog(null)}
          onConfirm={async (note) => {
            await api(`/admin/agent-setup/${taskId}/request-changes`, {
              method: 'POST',
              body: { note },
            });
            setNotice('Sent to the customer.');
            await load();
          }}
        />
      ) : null}
    </>
  );
}
