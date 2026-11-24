'use client';

import {
  AGENT_LANGUAGES,
  QUESTION_TYPES,
  USE_CASE_LABELS,
  USE_CASES,
  VOICE_GENDERS,
  type AgentConfig,
} from '@agex/shared/agents';
import { useState, type ReactNode } from 'react';
import { Alert, Field } from './ui';

type Question = NonNullable<AgentConfig['questions_to_ask']>[number];
type Faq = NonNullable<AgentConfig['faqs']>[number];
type Objection = NonNullable<AgentConfig['objection_handling']>[number];

const STEPS = ['Basics', 'Business', 'Opening', 'Conversation', 'Closing'] as const;
type Step = (typeof STEPS)[number];

export interface FieldError {
  path: string;
  message: string;
}

function StringList({
  items,
  onChange,
  placeholder,
  max,
}: {
  items: string[];
  onChange: (items: string[]) => void;
  placeholder: string;
  max: number;
}) {
  return (
    <div className="stack" style={{ gap: '0.5rem' }}>
      {items.map((item, i) => (
        <div key={i} className="row" style={{ flexWrap: 'nowrap' }}>
          <input
            value={item}
            onChange={(e) => onChange(items.map((v, j) => (j === i ? e.target.value : v)))}
            placeholder={placeholder}
          />
          <button
            type="button"
            className="btn ghost small"
            onClick={() => onChange(items.filter((_, j) => j !== i))}
            aria-label="Remove"
          >
            ✕
          </button>
        </div>
      ))}
      {items.length < max ? (
        <div>
          <button
            type="button"
            className="btn secondary small"
            onClick={() => onChange([...items, ''])}
          >
            + Add
          </button>
        </div>
      ) : null}
    </div>
  );
}

function PairList<T extends Record<string, string>>({
  items,
  onChange,
  fields,
  max,
  empty,
}: {
  items: T[];
  onChange: (items: T[]) => void;
  fields: { key: keyof T & string; label: string; multiline?: boolean }[];
  max: number;
  empty: T;
}) {
  return (
    <div className="stack" style={{ gap: '0.75rem' }}>
      {items.map((item, i) => (
        <div
          key={i}
          className="card stack"
          style={{ boxShadow: 'none', padding: '0.75rem', gap: '0.5rem' }}
        >
          {fields.map((f) => (
            <Field key={f.key} label={f.label}>
              {f.multiline ? (
                <textarea
                  rows={2}
                  value={item[f.key]}
                  onChange={(e) =>
                    onChange(items.map((v, j) => (j === i ? { ...v, [f.key]: e.target.value } : v)))
                  }
                />
              ) : (
                <input
                  value={item[f.key]}
                  onChange={(e) =>
                    onChange(items.map((v, j) => (j === i ? { ...v, [f.key]: e.target.value } : v)))
                  }
                />
              )}
            </Field>
          ))}
          <div>
            <button
              type="button"
              className="btn ghost small"
              onClick={() => onChange(items.filter((_, j) => j !== i))}
            >
              Remove
            </button>
          </div>
        </div>
      ))}
      {items.length < max ? (
        <div>
          <button
            type="button"
            className="btn secondary small"
            onClick={() => onChange([...items, { ...empty }])}
          >
            + Add
          </button>
        </div>
      ) : null}
    </div>
  );
}

function QuestionList({
  items,
  onChange,
}: {
  items: Question[];
  onChange: (items: Question[]) => void;
}) {
  const update = (i: number, patch: Partial<Question>) =>
    onChange(items.map((q, j) => (j === i ? { ...q, ...patch } : q)));
  return (
    <div className="stack" style={{ gap: '0.75rem' }}>
      {items.map((q, i) => (
        <div
          key={i}
          className="card stack"
          style={{ boxShadow: 'none', padding: '0.75rem', gap: '0.5rem' }}
        >
          <Field label="Question">
            <input value={q.question} onChange={(e) => update(i, { question: e.target.value })} />
          </Field>
          <div className="grid-2">
            <Field label="Save the answer as" hint="e.g. budget, city">
              <input
                value={q.field_key}
                onChange={(e) =>
                  update(i, { field_key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })
                }
              />
            </Field>
            <Field label="Answer type">
              <select
                value={q.type}
                onChange={(e) => update(i, { type: e.target.value as Question['type'] })}
              >
                {QUESTION_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t.replace('_', '/')}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {q.type === 'choice' ? (
            <Field label="Choices" hint="Comma-separated">
              <input
                value={(q.choices ?? []).join(', ')}
                onChange={(e) =>
                  update(i, {
                    choices: e.target.value
                      .split(',')
                      .map((c) => c.trim())
                      .filter(Boolean),
                  })
                }
              />
            </Field>
          ) : null}
          <div>
            <button
              type="button"
              className="btn ghost small"
              onClick={() => onChange(items.filter((_, j) => j !== i))}
            >
              Remove
            </button>
          </div>
        </div>
      ))}
      {items.length < 15 ? (
        <div>
          <button
            type="button"
            className="btn secondary small"
            onClick={() => onChange([...items, { question: '', field_key: '', type: 'text' }])}
          >
            + Add question
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Removes empty optional values so drafts validate cleanly. */
export function cleanConfig(config: AgentConfig): AgentConfig {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    if (typeof value === 'string') {
      if (value.trim()) out[key] = value.trim();
    } else if (Array.isArray(value)) {
      const items = value.filter((v) =>
        typeof v === 'string'
          ? v.trim()
          : Object.values(v as Record<string, unknown>).some(
              (x) => typeof x === 'string' && x.trim(),
            ),
      );
      if (items.length) out[key] = items;
    } else if (value !== undefined && value !== null) {
      out[key] = value;
    }
  }
  return out as AgentConfig;
}

export function AgentBuilder({
  initial,
  errors,
  busy,
  onSave,
  footer,
}: {
  initial: AgentConfig;
  errors: FieldError[];
  busy: boolean;
  onSave: (config: AgentConfig, submit: boolean) => void;
  footer?: ReactNode;
}) {
  const [config, setConfig] = useState<AgentConfig>(initial);
  const [step, setStep] = useState<Step>('Basics');
  const set = <K extends keyof AgentConfig>(key: K, value: AgentConfig[K]) =>
    setConfig((c) => ({ ...c, [key]: value }));
  const errorFor = (key: string) =>
    errors.find((e) => e.path === key || e.path.startsWith(`${key}.`))?.message;
  const stepFields: Record<Step, string[]> = {
    Basics: ['display_name', 'use_case', 'language', 'voice_gender', 'agent_persona_name'],
    Business: ['company_name', 'company_description', 'products_services'],
    Opening: ['greeting', 'ai_disclosure'],
    Conversation: [
      'instructions',
      'goals',
      'questions_to_ask',
      'faqs',
      'objection_handling',
      'do_not_say',
    ],
    Closing: ['closing_line', 'opt_out_line', 'notes_for_setup_team'],
  };
  const hasError = (s: Step) => stepFields[s].some((f) => errorFor(f));
  const err = (key: string) => {
    const message = errorFor(key);
    return message ? (
      <span className="small" style={{ color: 'var(--danger)' }}>
        {message}
      </span>
    ) : null;
  };

  return (
    <div className="stack">
      <div className="tabs" role="tablist">
        {STEPS.map((s, i) => (
          <button
            key={s}
            type="button"
            className={step === s ? 'active' : ''}
            onClick={() => setStep(s)}
          >
            {i + 1}. {s} {hasError(s) ? <span style={{ color: 'var(--danger)' }}>•</span> : null}
          </button>
        ))}
      </div>

      <div className="card stack">
        {step === 'Basics' ? (
          <>
            <div className="grid-2">
              <Field label="Agent name" hint="Only you see this, e.g. Lead caller">
                <input
                  value={config.display_name}
                  onChange={(e) => set('display_name', e.target.value)}
                  maxLength={60}
                />
                {err('display_name')}
              </Field>
              <Field label="What will it do?">
                <select
                  value={config.use_case}
                  onChange={(e) => set('use_case', e.target.value as AgentConfig['use_case'])}
                >
                  {USE_CASES.map((u) => (
                    <option key={u} value={u}>
                      {USE_CASE_LABELS[u]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Language">
                <select
                  value={config.language}
                  onChange={(e) => set('language', e.target.value as AgentConfig['language'])}
                >
                  {AGENT_LANGUAGES.map((l) => (
                    <option key={l} value={l}>
                      {l[0]!.toUpperCase() + l.slice(1)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Voice">
                <select
                  value={config.voice_gender}
                  onChange={(e) =>
                    set('voice_gender', e.target.value as AgentConfig['voice_gender'])
                  }
                >
                  {VOICE_GENDERS.map((g) => (
                    <option key={g} value={g}>
                      {g === 'female' ? 'Female' : 'Male'}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Name the agent uses on calls (optional)" hint="e.g. Priya">
                <input
                  value={config.agent_persona_name ?? ''}
                  onChange={(e) => set('agent_persona_name', e.target.value)}
                  maxLength={40}
                />
              </Field>
            </div>
          </>
        ) : null}

        {step === 'Business' ? (
          <>
            <Field label="Company name (said on calls)">
              <input
                value={config.company_name ?? ''}
                onChange={(e) => set('company_name', e.target.value)}
                maxLength={200}
              />
              {err('company_name')}
            </Field>
            <Field label="About your business" hint="What you do, where, for whom">
              <textarea
                rows={4}
                value={config.company_description ?? ''}
                onChange={(e) => set('company_description', e.target.value)}
                maxLength={2000}
              />
            </Field>
            <Field label="Products or services the agent can talk about">
              <textarea
                rows={4}
                value={config.products_services ?? ''}
                onChange={(e) => set('products_services', e.target.value)}
                maxLength={2000}
              />
            </Field>
          </>
        ) : null}

        {step === 'Opening' ? (
          <>
            <Field label="First thing the agent says">
              <textarea
                rows={3}
                value={config.greeting ?? ''}
                onChange={(e) => set('greeting', e.target.value)}
                maxLength={300}
              />
              {err('greeting')}
            </Field>
            <Field
              label="AI disclosure (required)"
              hint="Tells the person they are talking to an automated assistant"
            >
              <textarea
                rows={2}
                value={config.ai_disclosure ?? ''}
                onChange={(e) => set('ai_disclosure', e.target.value)}
                maxLength={200}
              />
              {err('ai_disclosure')}
            </Field>
          </>
        ) : null}

        {step === 'Conversation' ? (
          <>
            <Field label="Instructions / script" hint="How the agent should behave, step by step">
              <textarea
                rows={8}
                value={config.instructions ?? ''}
                onChange={(e) => set('instructions', e.target.value)}
                maxLength={8000}
              />
              {err('instructions')}
            </Field>
            <Field label="Goals of the call (1 to 5)">
              <StringList
                items={config.goals ?? []}
                onChange={(v) => set('goals', v)}
                placeholder="e.g. Book a showroom visit"
                max={5}
              />
              {err('goals')}
            </Field>
            <Field label="Questions to ask">
              <QuestionList
                items={config.questions_to_ask ?? []}
                onChange={(v) => set('questions_to_ask', v)}
              />
              {err('questions_to_ask')}
            </Field>
            <Field label="FAQs the agent can answer">
              <PairList<Faq>
                items={config.faqs ?? []}
                onChange={(v) => set('faqs', v)}
                fields={[
                  { key: 'q', label: 'Question' },
                  { key: 'a', label: 'Answer', multiline: true },
                ]}
                max={30}
                empty={{ q: '', a: '' }}
              />
            </Field>
            <Field label="Handling objections">
              <PairList<Objection>
                items={config.objection_handling ?? []}
                onChange={(v) => set('objection_handling', v)}
                fields={[
                  { key: 'objection', label: 'If they say…' },
                  { key: 'response', label: 'The agent responds…', multiline: true },
                ]}
                max={20}
                empty={{ objection: '', response: '' }}
              />
            </Field>
            <Field label="Never say / never promise">
              <StringList
                items={config.do_not_say ?? []}
                onChange={(v) => set('do_not_say', v)}
                placeholder="e.g. Never promise discounts"
                max={20}
              />
            </Field>
          </>
        ) : null}

        {step === 'Closing' ? (
          <>
            <Field label="Closing line">
              <textarea
                rows={2}
                value={config.closing_line ?? ''}
                onChange={(e) => set('closing_line', e.target.value)}
                maxLength={300}
              />
            </Field>
            <Field label="If the person asks not to be called again (required)">
              <textarea
                rows={2}
                value={config.opt_out_line ?? ''}
                onChange={(e) => set('opt_out_line', e.target.value)}
                maxLength={200}
              />
              {err('opt_out_line')}
            </Field>
            <Field label="Notes for our setup team (optional)">
              <textarea
                rows={3}
                value={config.notes_for_setup_team ?? ''}
                onChange={(e) => set('notes_for_setup_team', e.target.value)}
                maxLength={1000}
              />
            </Field>
          </>
        ) : null}
      </div>

      {errors.length ? (
        <Alert kind="error">Some fields need attention (marked with •).</Alert>
      ) : null}
      <div className="row between">
        <div className="row">
          {STEPS.indexOf(step) > 0 ? (
            <button
              type="button"
              className="btn secondary"
              onClick={() => setStep(STEPS[STEPS.indexOf(step) - 1]!)}
            >
              Back
            </button>
          ) : null}
          {STEPS.indexOf(step) < STEPS.length - 1 ? (
            <button
              type="button"
              className="btn secondary"
              onClick={() => setStep(STEPS[STEPS.indexOf(step) + 1]!)}
            >
              Next
            </button>
          ) : null}
        </div>
        <div className="row">
          {footer}
          <button
            type="button"
            className="btn secondary"
            disabled={busy}
            onClick={() => onSave(cleanConfig(config), false)}
          >
            Save draft
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => onSave(cleanConfig(config), true)}
          >
            {busy ? 'Saving…' : 'Submit for setup'}
          </button>
        </div>
      </div>
    </div>
  );
}

export const AGENT_STATUS: Record<string, { label: string; color: string; help: string }> = {
  draft: { label: 'Draft', color: '', help: 'Finish the details and submit it for setup.' },
  submitted: {
    label: 'Setting up',
    color: 'amber',
    help: 'Our team will set up your agent, usually within 24 hours.',
  },
  in_setup: { label: 'Setting up', color: 'amber', help: 'Our team is setting up your agent now.' },
  changes_requested: {
    label: 'Needs your input',
    color: 'red',
    help: 'Our team needs a few changes before going live.',
  },
  live: { label: 'Live', color: 'green', help: 'Your agent is ready to call.' },
  update_pending: {
    label: 'Update in progress',
    color: 'indigo',
    help: 'Your changes are being applied. The current version keeps working meanwhile.',
  },
  paused: { label: 'Paused', color: 'amber', help: 'This agent is not placing calls.' },
  archived: { label: 'Archived', color: '', help: '' },
};
