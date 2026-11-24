'use client';

import { can } from '@agex/shared/permissions';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useApp } from '@/components/app-context';
import { Alert, CopyButton, Field, formatDate, Spinner, StateSelect } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Branding {
  brand_name: string;
  logo_url: string | null;
  primary_color: string | null;
  support_email: string | null;
  support_phone: string | null;
  website: string | null;
  custom_domain: string | null;
  domain_status: 'none' | 'pending' | 'active' | 'failed';
  domain_note: string | null;
}

interface Client {
  id: string;
  name: string;
  status: string;
  created_at: string;
  available_minutes: number;
  deficit_minutes: number;
  members: number;
  minutes_30d: number;
  last_call_at: string | null;
  pending_invite: string | null;
}

interface ResellerHome {
  branding: Branding | null;
  wallet: { available_minutes: number; held_minutes: number; deficit_minutes: number };
  clients: Client[];
  cname_target: string | null;
}

const fmt = (n: number) => n.toLocaleString('en-IN');

function BrandingForm({
  orgId,
  initial,
  onSaved,
}: {
  orgId: string;
  initial: Branding | null;
  onSaved: () => void;
}) {
  const [form, setForm] = useState({
    brand_name: initial?.brand_name ?? '',
    primary_color: initial?.primary_color ?? '#4f46e5',
    logo_url: initial?.logo_url ?? '',
    support_email: initial?.support_email ?? '',
    support_phone: initial?.support_phone ?? '',
    website: initial?.website ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const onLogo = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 80_000) {
      setError('Logo must be under 80 KB (try a PNG or SVG).');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setForm((f) => ({ ...f, logo_url: String(reader.result) }));
    reader.readAsDataURL(file);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      await api(`/orgs/${orgId}/reseller/branding`, {
        method: 'PUT',
        body: {
          brand_name: form.brand_name,
          primary_color: form.primary_color || null,
          logo_url: form.logo_url || null,
          support_email: form.support_email || null,
          support_phone: form.support_phone || null,
          website: form.website || null,
        },
      });
      setSaved(true);
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card stack" onSubmit={submit}>
      <h2>Your brand</h2>
      <p className="small muted" style={{ margin: 0 }}>
        Your clients see this name, logo and colour everywhere in their dashboard, and contact you
        (not us) for help.
      </p>
      <div className="grid-2">
        <Field label="Brand name">
          <input
            value={form.brand_name}
            onChange={set('brand_name')}
            minLength={2}
            maxLength={60}
            required
          />
        </Field>
        <Field label="Main colour">
          <div className="row" style={{ gap: '0.5rem' }}>
            <input
              type="color"
              value={form.primary_color}
              onChange={set('primary_color')}
              style={{ width: 48, padding: 2 }}
            />
            <input
              value={form.primary_color}
              onChange={set('primary_color')}
              pattern="#[0-9a-fA-F]{6}"
              style={{ flex: 1 }}
            />
          </div>
        </Field>
        <Field label="Support email">
          <input type="email" value={form.support_email} onChange={set('support_email')} />
        </Field>
        <Field label="Support phone">
          <input value={form.support_phone} onChange={set('support_phone')} maxLength={30} />
        </Field>
        <Field label="Website">
          <input value={form.website} onChange={set('website')} placeholder="https://" />
        </Field>
        <Field label="Logo (PNG, JPEG, WebP or SVG, under 80 KB)">
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/svg+xml"
            onChange={(e) => onLogo(e.target.files?.[0])}
          />
        </Field>
      </div>
      <div className="row" style={{ gap: '0.75rem', alignItems: 'center' }}>
        <span className="small muted">Preview:</span>
        <span
          className="row"
          style={{
            gap: '0.5rem',
            padding: '0.4rem 0.75rem',
            borderRadius: 8,
            border: '1px solid var(--border)',
            fontWeight: 700,
          }}
        >
          {form.logo_url ? (
            <img
              src={form.logo_url}
              alt=""
              height={22}
              style={{ maxWidth: 110, objectFit: 'contain' }}
            />
          ) : null}
          {form.brand_name || 'Your brand'}
        </span>
        <span
          className="btn small"
          style={{ background: form.primary_color, borderColor: form.primary_color, color: '#fff' }}
        >
          Button
        </span>
        {form.logo_url ? (
          <button
            type="button"
            className="btn ghost small"
            onClick={() => setForm((f) => ({ ...f, logo_url: '' }))}
          >
            Remove logo
          </button>
        ) : null}
      </div>
      <Alert kind="error">{error}</Alert>
      {saved ? (
        <Alert kind="success">Saved. Your clients see it the next time they load a page.</Alert>
      ) : null}
      <div className="row">
        <button className="btn" disabled={busy}>
          {busy ? 'Saving…' : 'Save branding'}
        </button>
      </div>
    </form>
  );
}

function DomainCard({
  orgId,
  branding,
  target,
  onSaved,
}: {
  orgId: string;
  branding: Branding | null;
  target: string | null;
  onSaved: () => void;
}) {
  const [domain, setDomain] = useState(branding?.custom_domain ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const status = branding?.domain_status ?? 'none';
  const save = async (value: string | null) => {
    setBusy(true);
    setError('');
    try {
      await api(`/orgs/${orgId}/reseller/domain`, {
        method: 'PUT',
        body: { custom_domain: value },
      });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card stack">
      <h2>Your own web address</h2>
      <p className="small muted" style={{ margin: 0 }}>
        Optional. Clients then sign in at e.g. <code>app.yourbrand.com</code> and never see our
        address. Your API docs are published there too.
      </p>
      {!branding ? <Alert kind="info">Save your brand first.</Alert> : null}
      {branding?.custom_domain ? (
        <div className="stack" style={{ gap: '0.4rem' }}>
          <div>
            <strong className="mono">{branding.custom_domain}</strong>{' '}
            <span
              className={`badge ${status === 'active' ? 'green' : status === 'failed' ? 'red' : 'amber'}`}
            >
              {status === 'pending' ? 'waiting for setup' : status}
            </span>
          </div>
          {status !== 'active' ? (
            <p className="small" style={{ margin: 0 }}>
              At your domain provider, add a <strong>CNAME</strong> record:{' '}
              <code>{branding.custom_domain}</code> →{' '}
              <code>{target ?? 'the address our team gives you'}</code>. Then tell us using the Help
              button. We activate it (with a free SSL certificate), usually within a working day.
            </p>
          ) : (
            <p className="small" style={{ margin: 0 }}>
              Live. Invitation links now use this address. API docs:{' '}
              <a
                href={`https://${branding.custom_domain}/docs`}
                target="_blank"
                rel="noopener noreferrer"
              >
                https://{branding.custom_domain}/docs
              </a>
            </p>
          )}
          {branding.domain_note ? (
            <p className="small muted" style={{ margin: 0 }}>
              Note: {branding.domain_note}
            </p>
          ) : null}
          <div className="row">
            <button className="btn secondary small" disabled={busy} onClick={() => void save(null)}>
              Remove domain
            </button>
          </div>
        </div>
      ) : branding ? (
        <form
          className="row"
          style={{ gap: '0.5rem', flexWrap: 'wrap' }}
          onSubmit={(e) => {
            e.preventDefault();
            void save(domain.trim());
          }}
        >
          <input
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            placeholder="app.yourbrand.com"
            style={{ flex: 1, minWidth: 220 }}
            required
          />
          <button className="btn" disabled={busy}>
            Request domain
          </button>
        </form>
      ) : null}
      <Alert kind="error">{error}</Alert>
    </div>
  );
}

function TransferDialog({
  orgId,
  client,
  direction,
  max,
  onClose,
  onDone,
}: {
  orgId: string;
  client: Client;
  direction: 'to_client' | 'from_client';
  max: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const [minutes, setMinutes] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // One key per dialog: a double click or retry never moves minutes twice.
  const [key] = useState(() => `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(`/orgs/${orgId}/reseller/clients/${client.id}/transfer`, {
        method: 'POST',
        body: {
          minutes: Number(minutes),
          direction,
          note: note || undefined,
          idempotency_key: key,
        },
      });
      onDone();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <div className="backdrop" onClick={onClose}>
      <form
        className="dialog stack"
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <h2>
          {direction === 'to_client'
            ? `Give minutes to ${client.name}`
            : `Take minutes back from ${client.name}`}
        </h2>
        <p className="small muted" style={{ margin: 0 }}>
          {direction === 'to_client'
            ? `From your balance (${fmt(max)} available).`
            : `Only unused minutes (${fmt(max)} available) can be taken back.`}
        </p>
        <Field label="Minutes">
          <input
            type="number"
            min={1}
            max={max}
            step={1}
            value={minutes}
            onChange={(e) => setMinutes(e.target.value)}
            required
            autoFocus
          />
        </Field>
        <Field label="Note (shown in both statements)">
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={300}
            placeholder="e.g. Invoice #1042"
          />
        </Field>
        <Alert kind="error">{error}</Alert>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn" disabled={busy || !minutes || Number(minutes) > max}>
            {busy ? 'Moving…' : 'Confirm'}
          </button>
        </div>
      </form>
    </div>
  );
}

export default function ResellerPage() {
  const { org } = useApp();
  const canManage = can(org.role, 'reseller.manage');
  const [data, setData] = useState<ResellerHome>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [inviteLink, setInviteLink] = useState<{ client: string; url: string } | null>(null);
  const [transfer, setTransfer] = useState<{
    client: Client;
    direction: 'to_client' | 'from_client';
  } | null>(null);
  const [form, setForm] = useState({
    name: '',
    state_code: '',
    gstin: '',
    owner_email: '',
    initial_minutes: '',
  });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api<ResellerHome>(`/orgs/${org.id}/reseller`));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [org.id]);
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (fn: () => Promise<void>) => {
    setError('');
    setNotice('');
    try {
      await fn();
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const createClient = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    void run(async () => {
      const res = await api<{ client: { name: string }; invite_url: string }>(
        `/orgs/${org.id}/reseller/clients`,
        {
          method: 'POST',
          body: {
            name: form.name,
            state_code: form.state_code,
            gstin: form.gstin || undefined,
            owner_email: form.owner_email,
            initial_minutes: form.initial_minutes ? Number(form.initial_minutes) : undefined,
          },
        },
      );
      setInviteLink({ client: res.client.name, url: res.invite_url });
      setForm({ name: '', state_code: '', gstin: '', owner_email: '', initial_minutes: '' });
    }).finally(() => setBusy(false));
  };

  if (!data && !error) return <Spinner />;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Clients &amp; branding</h1>
          <p className="muted">
            Give your clients their own branded dashboard and share your wholesale minutes with
            them.
          </p>
        </div>
        <Link className="btn secondary" href="/app/billing">
          Buy wholesale minutes
        </Link>
      </div>
      <Alert kind="error">{error}</Alert>
      {notice ? <Alert kind="success">{notice}</Alert> : null}

      {data ? (
        <>
          <div className="cards">
            <div className="card kpi">
              <div className="label">Your available minutes</div>
              <div className="value">{fmt(data.wallet.available_minutes)}</div>
            </div>
            <div className="card kpi">
              <div className="label">Clients</div>
              <div className="value">{data.clients.length}</div>
            </div>
            <div className="card kpi">
              <div className="label">Minutes with clients</div>
              <div className="value">
                {fmt(data.clients.reduce((n, c) => n + Math.max(0, c.available_minutes), 0))}
              </div>
            </div>
            <div className="card kpi">
              <div className="label">Clients’ usage (30 days)</div>
              <div className="value">
                {fmt(data.clients.reduce((n, c) => n + c.minutes_30d, 0))}
              </div>
            </div>
          </div>

          {inviteLink ? (
            <div className="card stack" style={{ borderColor: 'var(--accent)' }}>
              <strong>Invitation link for {inviteLink.client}</strong>
              <p className="small muted" style={{ margin: 0 }}>
                Send this to your client. The first person to open it and sign up becomes the owner
                of their account. It works for 7 days.
              </p>
              <div className="row" style={{ gap: '0.5rem' }}>
                <code className="mono" style={{ wordBreak: 'break-all', flex: 1 }}>
                  {inviteLink.url}
                </code>
                <CopyButton text={inviteLink.url} />
              </div>
              <div className="row">
                <button className="btn small secondary" onClick={() => setInviteLink(null)}>
                  Done
                </button>
              </div>
            </div>
          ) : null}

          <div className="card stack">
            <h2>Clients</h2>
            {data.clients.length === 0 ? (
              <p className="muted">No clients yet. Add your first one below.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Client</th>
                      <th>Minutes left</th>
                      <th>Used (30 days)</th>
                      <th>People</th>
                      <th>Last call</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {data.clients.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <strong>{c.name}</strong>{' '}
                          {c.status !== 'active' ? (
                            <span className="badge red">{c.status}</span>
                          ) : null}
                          {c.pending_invite && c.members === 0 ? (
                            <div className="small muted">Invitation sent to {c.pending_invite}</div>
                          ) : null}
                        </td>
                        <td>
                          {fmt(c.available_minutes)}
                          {c.deficit_minutes ? (
                            <div className="small delta-down">{c.deficit_minutes} owed</div>
                          ) : null}
                        </td>
                        <td>{fmt(c.minutes_30d)}</td>
                        <td>{c.members}</td>
                        <td className="small">
                          {c.last_call_at ? formatDate(c.last_call_at) : '—'}
                        </td>
                        <td>
                          {canManage ? (
                            <div className="row" style={{ gap: '0.3rem', flexWrap: 'wrap' }}>
                              <button
                                className="btn small"
                                onClick={() => setTransfer({ client: c, direction: 'to_client' })}
                              >
                                Give minutes
                              </button>
                              <button
                                className="btn secondary small"
                                disabled={c.available_minutes <= 0}
                                onClick={() => setTransfer({ client: c, direction: 'from_client' })}
                              >
                                Take back
                              </button>
                              <button
                                className="btn secondary small"
                                onClick={() => {
                                  const email = window.prompt(
                                    `Email of the person to invite to ${c.name}:`,
                                    c.pending_invite ?? '',
                                  );
                                  if (!email) return;
                                  void run(async () => {
                                    const res = await api<{ invite_url: string }>(
                                      `/orgs/${org.id}/reseller/clients/${c.id}/invitations`,
                                      { method: 'POST', body: { email } },
                                    );
                                    setInviteLink({ client: c.name, url: res.invite_url });
                                  });
                                }}
                              >
                                Invite link
                              </button>
                              <button
                                className="btn secondary small"
                                onClick={() => {
                                  const suspend = c.status === 'active';
                                  const reason = window.prompt(
                                    suspend
                                      ? `Pause ${c.name}? Their campaigns stop until you restore them. Reason:`
                                      : `Restore ${c.name}? Reason:`,
                                  );
                                  if (!reason || reason.trim().length < 5) return;
                                  void run(async () => {
                                    await api(`/orgs/${org.id}/reseller/clients/${c.id}/status`, {
                                      method: 'POST',
                                      body: { status: suspend ? 'suspended' : 'active', reason },
                                    });
                                    setNotice(
                                      suspend
                                        ? `${c.name} is paused.`
                                        : `${c.name} is active again.`,
                                    );
                                  });
                                }}
                              >
                                {c.status === 'active' ? 'Pause' : 'Restore'}
                              </button>
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {canManage ? (
              <form
                className="stack"
                onSubmit={createClient}
                style={{ borderTop: '1px solid var(--border)', paddingTop: '1rem' }}
              >
                <strong>Add a client</strong>
                <div className="grid-2">
                  <Field label="Business name">
                    <input
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                      minLength={2}
                      maxLength={120}
                      required
                    />
                  </Field>
                  <Field label="Owner’s email">
                    <input
                      type="email"
                      value={form.owner_email}
                      onChange={(e) => setForm({ ...form, owner_email: e.target.value })}
                      required
                    />
                  </Field>
                  <Field label="State">
                    <StateSelect
                      value={form.state_code}
                      onChange={(v) => setForm({ ...form, state_code: v })}
                    />
                  </Field>
                  <Field label="GSTIN (optional)">
                    <input
                      value={form.gstin}
                      onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })}
                      maxLength={15}
                    />
                  </Field>
                  <Field label="Opening minutes (optional)">
                    <input
                      type="number"
                      min={0}
                      max={data.wallet.available_minutes}
                      value={form.initial_minutes}
                      onChange={(e) => setForm({ ...form, initial_minutes: e.target.value })}
                    />
                  </Field>
                </div>
                <div className="row">
                  <button className="btn" disabled={busy || !form.state_code}>
                    {busy ? 'Creating…' : 'Create client'}
                  </button>
                </div>
              </form>
            ) : null}
          </div>

          {canManage ? (
            <>
              <BrandingForm orgId={org.id} initial={data.branding} onSaved={() => void load()} />
              <DomainCard
                orgId={org.id}
                branding={data.branding}
                target={data.cname_target}
                onSaved={() => void load()}
              />
            </>
          ) : null}
        </>
      ) : null}

      {transfer && data ? (
        <TransferDialog
          orgId={org.id}
          client={transfer.client}
          direction={transfer.direction}
          max={
            transfer.direction === 'to_client'
              ? data.wallet.available_minutes
              : transfer.client.available_minutes
          }
          onClose={() => setTransfer(null)}
          onDone={() => {
            setNotice(
              transfer.direction === 'to_client' ? 'Minutes given.' : 'Minutes taken back.',
            );
            void load();
          }}
        />
      ) : null}
    </>
  );
}
