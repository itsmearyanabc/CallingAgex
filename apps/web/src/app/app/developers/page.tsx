'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useApp } from '@/components/app-context';
import { Alert, ConfirmDialog, CopyButton, Field, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  created_by_email: string | null;
}

interface Webhook {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  is_active: boolean;
  created_at: string;
  failed_7d: number;
  last_delivered_at: string | null;
}

interface Delivery {
  id: string;
  event_type: string;
  status: string;
  attempts: number;
  last_status: number | null;
  last_error: string | null;
  next_attempt_at: string;
  created_at: string;
  delivered_at: string | null;
}

interface Developers {
  api_access: boolean;
  keys: ApiKey[];
  webhooks: Webhook[];
  events: string[];
}

const EVENT_LABEL: Record<string, string> = {
  'call.completed': 'Call completed',
  'campaign.completed': 'Campaign finished or stopped',
  'balance.low': 'Balance low',
};

/** Shows a secret once, with a copy button and a clear warning. */
function OneTimeSecret({
  label,
  value,
  onDone,
}: {
  label: string;
  value: string;
  onDone: () => void;
}) {
  return (
    <div className="card stack" style={{ borderColor: 'var(--warning)' }}>
      <strong>{label}</strong>
      <p className="small muted" style={{ margin: 0 }}>
        Copy it now and store it somewhere safe (e.g. your server&apos;s environment variables). You
        won&apos;t be able to see it again.
      </p>
      <div className="row" style={{ gap: '0.5rem' }}>
        <code className="mono" style={{ wordBreak: 'break-all', flex: 1 }}>
          {value}
        </code>
        <CopyButton text={value} />
      </div>
      <div className="row">
        <button className="btn small" onClick={onDone}>
          I&apos;ve saved it
        </button>
      </div>
    </div>
  );
}

function Deliveries({ orgId, webhookId }: { orgId: string; webhookId: string }) {
  const [items, setItems] = useState<Delivery[]>();
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setItems(
        (await api<{ deliveries: Delivery[] }>(`/orgs/${orgId}/webhooks/${webhookId}/deliveries`))
          .deliveries,
      );
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [orgId, webhookId]);
  useEffect(() => {
    void load();
  }, [load]);
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!items) return <Spinner />;
  if (!items.length) return <p className="small muted">No deliveries yet.</p>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Event</th>
            <th>Status</th>
            <th>Attempts</th>
            <th>Response</th>
            <th>Created</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {items.map((d) => (
            <tr key={d.id}>
              <td className="mono">{d.event_type}</td>
              <td>
                <span
                  className={`badge ${d.status === 'succeeded' ? 'green' : d.status === 'failed' ? 'red' : 'amber'}`}
                >
                  {d.status === 'pending' && d.attempts > 0 ? 'retrying' : d.status}
                </span>
              </td>
              <td>{d.attempts}</td>
              <td className="small">
                {d.last_error ?? (d.last_status ? `HTTP ${d.last_status}` : '—')}
              </td>
              <td className="small">{formatDate(d.created_at)}</td>
              <td>
                {d.status === 'failed' ? (
                  <button
                    className="btn secondary small"
                    onClick={async () => {
                      await api(`/orgs/${orgId}/webhook-deliveries/${d.id}/retry`, {
                        method: 'POST',
                      });
                      await load();
                    }}
                  >
                    Retry
                  </button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function DevelopersPage() {
  const { org } = useApp();
  const [data, setData] = useState<Developers>();
  const [error, setError] = useState('');
  const [secret, setSecret] = useState<{ label: string; value: string } | null>(null);
  const [keyName, setKeyName] = useState('');
  const [canWrite, setCanWrite] = useState(false);
  const [hookUrl, setHookUrl] = useState('');
  const [hookEvents, setHookEvents] = useState<string[]>(['call.completed', 'campaign.completed']);
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const [deleting, setDeleting] = useState<Webhook | null>(null);
  const [openLog, setOpenLog] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      setData(await api<Developers>(`/orgs/${org.id}/developers`));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [org.id]);
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const createKey = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const res = await api<{ key: string }>(`/orgs/${org.id}/api-keys`, {
        method: 'POST',
        body: { name: keyName, scopes: canWrite ? ['read', 'campaigns:write'] : ['read'] },
      });
      setSecret({ label: `API key "${keyName}"`, value: res.key });
      setKeyName('');
      setCanWrite(false);
    });
  };

  const createHook = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const res = await api<{ secret: string }>(`/orgs/${org.id}/webhooks`, {
        method: 'POST',
        body: { url: hookUrl, events: hookEvents },
      });
      setSecret({ label: 'Webhook signing secret', value: res.secret });
      setHookUrl('');
    });
  };

  if (!data && !error) return <Spinner />;
  const activeKeys = data?.keys.filter((k) => !k.revoked_at) ?? [];
  const revokedKeys = data?.keys.filter((k) => k.revoked_at) ?? [];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Developers</h1>
          <p className="muted">
            Connect your CRM or website: start campaigns and read results with the API, and get
            events by webhook.
          </p>
        </div>
        <Link
          className="btn secondary"
          href={org.brand?.partner_id ? `/partner-docs?p=${org.brand.partner_id}` : '/docs'}
          target="_blank"
        >
          API documentation ↗
        </Link>
      </div>
      <Alert kind="error">{error}</Alert>
      {notice ? <Alert kind="success">{notice}</Alert> : null}
      {secret ? (
        <OneTimeSecret label={secret.label} value={secret.value} onDone={() => setSecret(null)} />
      ) : null}

      {data && !data.api_access ? (
        <Alert kind="info">
          API access isn&apos;t enabled for your account yet. Use the Help button to ask us to turn
          it on. Webhooks for dashboard campaigns work without it.
        </Alert>
      ) : null}

      {data ? (
        <>
          <div className="card stack">
            <h2>API keys</h2>
            <p className="small muted" style={{ margin: 0 }}>
              A key acts on your behalf. It stops working if you leave the organization or are no
              longer an admin. Up to 10 active keys.
            </p>
            {activeKeys.length ? (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Key</th>
                      <th>Permissions</th>
                      <th>Created by</th>
                      <th>Last used</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {activeKeys.map((k) => (
                      <tr key={k.id}>
                        <td>{k.name}</td>
                        <td className="mono">{k.prefix}…</td>
                        <td className="small">
                          {k.scopes.includes('campaigns:write')
                            ? 'Read + run campaigns'
                            : 'Read only'}
                        </td>
                        <td className="small">{k.created_by_email ?? '—'}</td>
                        <td className="small">
                          {k.last_used_at ? formatDate(k.last_used_at) : 'Never'}
                        </td>
                        <td>
                          <button className="btn secondary small" onClick={() => setRevoking(k)}>
                            Revoke
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="muted small">No active keys.</p>
            )}
            {data.api_access ? (
              <form
                className="row"
                onSubmit={createKey}
                style={{ gap: '0.75rem', flexWrap: 'wrap', alignItems: 'flex-end' }}
              >
                <Field label="New key name">
                  <input
                    value={keyName}
                    onChange={(e) => setKeyName(e.target.value)}
                    placeholder="e.g. CRM integration"
                    maxLength={80}
                    required
                  />
                </Field>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={canWrite}
                    onChange={(e) => setCanWrite(e.target.checked)}
                  />
                  Allow starting and controlling campaigns
                </label>
                <button className="btn" disabled={busy || !keyName.trim()}>
                  Create key
                </button>
              </form>
            ) : null}
            {revokedKeys.length ? (
              <details>
                <summary className="small muted">{revokedKeys.length} revoked key(s)</summary>
                <ul className="small muted">
                  {revokedKeys.map((k) => (
                    <li key={k.id}>
                      {k.name} ({k.prefix}…) revoked {formatDate(k.revoked_at)}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>

          <div className="card stack">
            <h2>Webhooks</h2>
            <p className="small muted" style={{ margin: 0 }}>
              We POST a signed JSON event to your URL. Verify the{' '}
              <code>{org.brand ? 'Webhook-Signature' : 'CallingAgex-Signature'}</code> header with
              your signing secret (see the{' '}
              <Link
                href={
                  org.brand?.partner_id
                    ? `/partner-docs?p=${org.brand.partner_id}#webhooks`
                    : '/docs#webhooks'
                }
              >
                docs
              </Link>
              ). Failed deliveries are retried for about a day and a half.
            </p>
            {data.webhooks.map((w) => (
              <div
                key={w.id}
                className="stack"
                style={{ borderTop: '1px solid var(--border)', paddingTop: '0.75rem' }}
              >
                <div className="row between" style={{ flexWrap: 'wrap' }}>
                  <div>
                    <div className="mono" style={{ wordBreak: 'break-all' }}>
                      {w.url}
                    </div>
                    <div className="small muted">
                      {w.events.map((e) => EVENT_LABEL[e] ?? e).join(' · ')}
                      {w.last_delivered_at
                        ? ` · last delivered ${formatDate(w.last_delivered_at)}`
                        : ''}
                      {w.failed_7d ? ` · ${w.failed_7d} failed in 7 days` : ''}
                    </div>
                  </div>
                  <div className="row" style={{ gap: '0.35rem', flexWrap: 'wrap' }}>
                    <span className={`badge ${w.is_active ? 'green' : ''}`}>
                      {w.is_active ? 'on' : 'off'}
                    </span>
                    <button
                      className="btn secondary small"
                      disabled={busy || !w.is_active}
                      onClick={() =>
                        void run(async () => {
                          await api(`/orgs/${org.id}/webhooks/${w.id}/test`, { method: 'POST' });
                          setNotice('Test event queued. It arrives within about a minute.');
                          setOpenLog(w.id);
                        })
                      }
                    >
                      Send test
                    </button>
                    <button
                      className="btn secondary small"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await api(`/orgs/${org.id}/webhooks/${w.id}`, {
                            method: 'PATCH',
                            body: { is_active: !w.is_active },
                          });
                        })
                      }
                    >
                      {w.is_active ? 'Turn off' : 'Turn on'}
                    </button>
                    <button
                      className="btn secondary small"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          const res = await api<{ secret: string }>(
                            `/orgs/${org.id}/webhooks/${w.id}/rotate-secret`,
                            { method: 'POST' },
                          );
                          setSecret({ label: 'New webhook signing secret', value: res.secret });
                        })
                      }
                    >
                      New secret
                    </button>
                    <button
                      className="btn secondary small"
                      onClick={() => setOpenLog(openLog === w.id ? null : w.id)}
                    >
                      {openLog === w.id ? 'Hide log' : 'Delivery log'}
                    </button>
                    <button className="btn secondary small" onClick={() => setDeleting(w)}>
                      Delete
                    </button>
                  </div>
                </div>
                {openLog === w.id ? <Deliveries orgId={org.id} webhookId={w.id} /> : null}
              </div>
            ))}
            <form
              className="stack"
              onSubmit={createHook}
              style={{ borderTop: '1px solid var(--border)', paddingTop: '0.75rem' }}
            >
              <Field label="Endpoint URL (https)">
                <input
                  type="url"
                  value={hookUrl}
                  onChange={(e) => setHookUrl(e.target.value)}
                  placeholder="https://example.com/webhooks/calling-agex"
                  required
                />
              </Field>
              <div className="row" style={{ gap: '1rem', flexWrap: 'wrap' }}>
                {data.events.map((ev) => (
                  <label key={ev} className="check">
                    <input
                      type="checkbox"
                      checked={hookEvents.includes(ev)}
                      onChange={(e) =>
                        setHookEvents((prev) =>
                          e.target.checked ? [...prev, ev] : prev.filter((x) => x !== ev),
                        )
                      }
                    />
                    {EVENT_LABEL[ev] ?? ev}
                  </label>
                ))}
              </div>
              <div className="row">
                <button className="btn" disabled={busy || !hookUrl || hookEvents.length === 0}>
                  Add webhook
                </button>
              </div>
            </form>
          </div>
        </>
      ) : null}

      {revoking ? (
        <ConfirmDialog
          title={`Revoke "${revoking.name}"?`}
          confirmLabel="Revoke key"
          message="Anything using this key stops working immediately. This can't be undone."
          danger
          onClose={() => setRevoking(null)}
          onConfirm={async () => {
            await api(`/orgs/${org.id}/api-keys/${revoking.id}/revoke`, { method: 'POST' });
            setRevoking(null);
            await load();
          }}
        />
      ) : null}
      {deleting ? (
        <ConfirmDialog
          title="Delete this webhook?"
          confirmLabel="Delete webhook"
          message={`Events stop being sent to ${deleting.url}. Pending retries are cancelled.`}
          danger
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await api(`/orgs/${org.id}/webhooks/${deleting.id}`, { method: 'DELETE' });
            setDeleting(null);
            await load();
          }}
        />
      ) : null}
    </>
  );
}
