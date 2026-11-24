'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useApp } from '@/components/app-context';
import { DAY_LABELS } from '@/components/campaign-ui';
import { Alert, Field, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Agent {
  id: string;
  display_name: string;
  status: string;
}
interface List {
  id: string;
  name: string;
  contact_count: number;
}

export default function NewCampaignPage() {
  const { org } = useApp();
  const router = useRouter();
  const [agents, setAgents] = useState<Agent[]>();
  const [lists, setLists] = useState<List[]>([]);
  const [name, setName] = useState('');
  const [agentId, setAgentId] = useState('');
  const [listIds, setListIds] = useState<string[]>([]);
  const [purpose, setPurpose] = useState<'service' | 'transactional' | 'promotional'>('service');
  const [start, setStart] = useState('10:00');
  const [end, setEnd] = useState('19:00');
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5, 6]);
  const [scheduleAt, setScheduleAt] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([
      api<{ agents: Agent[] }>(`/orgs/${org.id}/agents`),
      api<{ lists: List[] }>(`/orgs/${org.id}/lists`),
      api<{ settings: { calling_window_start: string; calling_window_end: string } }>(
        `/orgs/${org.id}/settings`,
      ),
    ])
      .then(([a, l, s]) => {
        const callable = a.agents.filter((x) => ['live', 'update_pending'].includes(x.status));
        setAgents(callable);
        setAgentId(callable[0]?.id ?? '');
        setLists(l.lists);
        setStart(s.settings.calling_window_start);
        setEnd(s.settings.calling_window_end);
      })
      .catch((err) => setError(errorMessage(err)));
  }, [org.id]);

  if (!agents) return error ? <Alert kind="error">{error}</Alert> : <Spinner />;
  if (agents.length === 0) {
    return (
      <div className="card stack">
        <h1>New campaign</h1>
        <Alert>
          You need a live agent first. Build one in “AI agents”; our team makes it live.
        </Alert>
      </div>
    );
  }

  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
          const res = await api<{ campaign: { id: string } }>(`/orgs/${org.id}/campaigns`, {
            method: 'POST',
            body: {
              name: name.trim(),
              agent_id: agentId,
              list_ids: listIds,
              purpose,
              window_start: start,
              window_end: end,
              days_of_week: days,
              ...(scheduleAt ? { schedule_start_at: new Date(scheduleAt).toISOString() } : {}),
            },
          });
          router.replace(`/app/campaigns/${res.campaign.id}`);
        } catch (err) {
          setError(errorMessage(err));
          setBusy(false);
        }
      }}
    >
      <div className="page-head">
        <h1>New campaign</h1>
      </div>
      <div className="card stack">
        <div className="grid-2">
          <Field label="Campaign name">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              minLength={2}
              maxLength={100}
            />
          </Field>
          <Field label="Agent">
            <select value={agentId} onChange={(e) => setAgentId(e.target.value)}>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.display_name}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Purpose"
            hint="Promotional calls need DLT registration — contact support to enable"
          >
            <select value={purpose} onChange={(e) => setPurpose(e.target.value as typeof purpose)}>
              <option value="service">Service (existing customers, reminders, follow-ups)</option>
              <option value="transactional">Transactional (orders, payments, appointments)</option>
              <option value="promotional">Promotional (offers, marketing)</option>
            </select>
          </Field>
          <Field label="Start" hint="Leave empty to start as soon as you launch">
            <input
              type="datetime-local"
              value={scheduleAt}
              onChange={(e) => setScheduleAt(e.target.value)}
            />
          </Field>
        </div>
        <Field label="Who to call">
          {lists.length === 0 ? (
            <Alert>Create a contact list first (Contacts → Lists or Import CSV).</Alert>
          ) : (
            <div className="stack" style={{ gap: '0.35rem' }}>
              {lists.map((l) => (
                <label key={l.id} className="check">
                  <input
                    type="checkbox"
                    checked={listIds.includes(l.id)}
                    onChange={(e) =>
                      setListIds(
                        e.target.checked ? [...listIds, l.id] : listIds.filter((x) => x !== l.id),
                      )
                    }
                  />
                  <span>
                    {l.name} <span className="muted">({l.contact_count} contacts)</span>
                  </span>
                </label>
              ))}
            </div>
          )}
        </Field>
        <div className="grid-2">
          <Field label="Call from (India time)">
            <input type="time" value={start} onChange={(e) => setStart(e.target.value)} />
          </Field>
          <Field label="Until">
            <input type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
          </Field>
        </div>
        <Field label="Days">
          <div className="row">
            {DAY_LABELS.map((d, i) => (
              <label key={d} className="check">
                <input
                  type="checkbox"
                  checked={days.includes(i)}
                  onChange={(e) =>
                    setDays(e.target.checked ? [...days, i].sort() : days.filter((x) => x !== i))
                  }
                />
                <span>{d}</span>
              </label>
            ))}
          </div>
        </Field>
      </div>
      <Alert kind="error">{error}</Alert>
      <div>
        <button className="btn" disabled={busy || listIds.length === 0 || days.length === 0}>
          {busy ? 'Saving…' : 'Continue to review'}
        </button>
      </div>
    </form>
  );
}
