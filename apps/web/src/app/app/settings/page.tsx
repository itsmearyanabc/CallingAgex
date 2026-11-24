'use client';

import { can, ORG_ROLES, type OrgRole } from '@agex/shared/permissions';
import { useEffect, useState, type FormEvent } from 'react';
import { useApp } from '@/components/app-context';
import { TotpEnroll } from '@/components/mfa';
import { Alert, Field, Spinner, StateSelect } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { supabaseBrowser } from '@/lib/supabase/client';

type Tab = 'organization' | 'calling' | 'security' | 'profile';

interface Organization {
  name: string;
  industry: string | null;
  state_code: string | null;
  gstin: string | null;
  billing_name: string | null;
  billing_address: {
    line1: string;
    line2?: string;
    city: string;
    state: string;
    pincode: string;
  } | null;
}
interface Settings {
  calling_window_start: string;
  calling_window_end: string;
  low_balance_minutes: number;
  transcript_retention_days: number;
  transcript_min_role: OrgRole;
  require_mfa: boolean;
  notify_emails: string[];
}

function useSaver() {
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, success = 'Saved.') => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
      setNotice(success);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return { error, notice, busy, run };
}

function OrganizationTab() {
  const { org, refresh } = useApp();
  const [form, setForm] = useState<Organization>();
  const { error, notice, busy, run } = useSaver();
  const editable = can(org.role, 'org.edit') && org.status === 'active';

  useEffect(() => {
    api<{ organization: Organization }>(`/orgs/${org.id}`).then((d) => setForm(d.organization));
  }, [org.id]);
  if (!form) return <Spinner />;

  const address = form.billing_address ?? {
    line1: '',
    line2: '',
    city: '',
    state: '',
    pincode: '',
  };
  const setAddress = (patch: Partial<typeof address>) =>
    setForm({ ...form, billing_address: { ...address, ...patch } });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const hasAddress = address.line1 || address.city || address.pincode;
    void run(async () => {
      await api(`/orgs/${org.id}`, {
        method: 'PATCH',
        body: {
          name: form.name.trim(),
          industry: form.industry?.trim() || null,
          state_code: form.state_code || null,
          gstin: form.gstin?.trim() || null,
          billing_name: form.billing_name?.trim() || null,
          billing_address: hasAddress ? { ...address, line2: address.line2 || undefined } : null,
        },
      });
      await refresh();
    });
  };

  return (
    <form className="card stack" onSubmit={submit}>
      <fieldset disabled={!editable} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="grid-2">
          <Field label="Business name">
            <input
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
            />
          </Field>
          <Field label="Industry">
            <input
              value={form.industry ?? ''}
              onChange={(e) => setForm({ ...form, industry: e.target.value })}
            />
          </Field>
          <Field label="State" hint="Decides CGST+SGST or IGST on invoices">
            <StateSelect
              value={form.state_code ?? ''}
              onChange={(v) => setForm({ ...form, state_code: v })}
            />
          </Field>
          <Field label="GSTIN">
            <input
              value={form.gstin ?? ''}
              onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })}
              maxLength={15}
            />
          </Field>
        </div>
        <h3>Billing details</h3>
        <div className="grid-2">
          <Field label="Legal / billing name">
            <input
              value={form.billing_name ?? ''}
              onChange={(e) => setForm({ ...form, billing_name: e.target.value })}
            />
          </Field>
          <Field label="Address line 1">
            <input value={address.line1} onChange={(e) => setAddress({ line1: e.target.value })} />
          </Field>
          <Field label="Address line 2">
            <input
              value={address.line2 ?? ''}
              onChange={(e) => setAddress({ line2: e.target.value })}
            />
          </Field>
          <Field label="City">
            <input value={address.city} onChange={(e) => setAddress({ city: e.target.value })} />
          </Field>
          <Field label="State">
            <input value={address.state} onChange={(e) => setAddress({ state: e.target.value })} />
          </Field>
          <Field label="PIN code">
            <input
              value={address.pincode}
              onChange={(e) => setAddress({ pincode: e.target.value })}
              maxLength={6}
            />
          </Field>
        </div>
      </fieldset>
      <Alert kind="error">{error}</Alert>
      <Alert kind="success">{notice}</Alert>
      {editable ? (
        <div>
          <button className="btn" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      ) : (
        <p className="muted small">Only admins and owners can edit these details.</p>
      )}
    </form>
  );
}

function CallingTab() {
  const { org } = useApp();
  const [form, setForm] = useState<Settings>();
  const [emails, setEmails] = useState('');
  const { error, notice, busy, run } = useSaver();
  const editable = can(org.role, 'settings.edit') && org.status === 'active';

  useEffect(() => {
    api<{ settings: Settings }>(`/orgs/${org.id}/settings`).then((d) => {
      setForm(d.settings);
      setEmails(d.settings.notify_emails.join(', '));
    });
  }, [org.id]);
  if (!form) return <Spinner />;

  return (
    <form
      className="card stack"
      onSubmit={(event) => {
        event.preventDefault();
        void run(() =>
          api(`/orgs/${org.id}/settings`, {
            method: 'PATCH',
            body: {
              calling_window_start: form.calling_window_start,
              calling_window_end: form.calling_window_end,
              low_balance_minutes: Number(form.low_balance_minutes),
              transcript_retention_days: Number(form.transcript_retention_days),
              transcript_min_role: form.transcript_min_role,
              require_mfa: form.require_mfa,
              notify_emails: emails
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
            },
          }),
        );
      }}
    >
      <fieldset disabled={!editable} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <h3>Calling window (India time)</h3>
        <div className="grid-2">
          <Field label="Start">
            <input
              type="time"
              value={form.calling_window_start}
              onChange={(e) => setForm({ ...form, calling_window_start: e.target.value })}
            />
          </Field>
          <Field label="End">
            <input
              type="time"
              value={form.calling_window_end}
              onChange={(e) => setForm({ ...form, calling_window_end: e.target.value })}
            />
          </Field>
        </div>
        <h3>Alerts</h3>
        <div className="grid-2">
          <Field label="Low balance alert at (minutes)">
            <input
              type="number"
              min={0}
              value={form.low_balance_minutes}
              onChange={(e) => setForm({ ...form, low_balance_minutes: Number(e.target.value) })}
            />
          </Field>
          <Field label="Extra alert emails" hint="Comma-separated, up to 10">
            <input value={emails} onChange={(e) => setEmails(e.target.value)} />
          </Field>
        </div>
        <h3>Privacy</h3>
        <div className="grid-2">
          <Field label="Keep call transcripts for (days)" hint="30 to 1095 days">
            <input
              type="number"
              min={30}
              max={1095}
              value={form.transcript_retention_days}
              onChange={(e) =>
                setForm({ ...form, transcript_retention_days: Number(e.target.value) })
              }
            />
          </Field>
          <Field label="Who can read transcripts">
            <select
              value={form.transcript_min_role}
              onChange={(e) => setForm({ ...form, transcript_min_role: e.target.value as OrgRole })}
            >
              {ORG_ROLES.map((r) => (
                <option key={r} value={r}>
                  {r} and above
                </option>
              ))}
            </select>
          </Field>
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={form.require_mfa}
            onChange={(e) => setForm({ ...form, require_mfa: e.target.checked })}
          />
          <span>Require two-factor authentication for every member of this organization</span>
        </label>
      </fieldset>
      <Alert kind="error">{error}</Alert>
      <Alert kind="success">{notice}</Alert>
      {editable ? (
        <div>
          <button className="btn" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      ) : (
        <p className="muted small">Only admins and owners can change these settings.</p>
      )}
    </form>
  );
}

function SecurityTab() {
  const [factors, setFactors] =
    useState<{ id: string; friendly_name?: string; created_at: string }[]>();
  const [enrolling, setEnrolling] = useState(false);
  const { error, notice, busy, run } = useSaver();
  const [password, setPassword] = useState('');

  const loadFactors = async () => {
    const { data } = await supabaseBrowser().auth.mfa.listFactors();
    setFactors(data?.totp ?? []);
  };
  useEffect(() => {
    void loadFactors();
  }, []);

  return (
    <>
      <div className="card stack">
        <h2>Two-factor authentication</h2>
        {factors === undefined ? (
          <Spinner />
        ) : factors.length > 0 ? (
          <>
            <Alert kind="success">Two-factor authentication is on.</Alert>
            <div>
              <button
                className="btn secondary"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    for (const factor of factors) {
                      const { error: e } = await supabaseBrowser().auth.mfa.unenroll({
                        factorId: factor.id,
                      });
                      if (e) throw e;
                    }
                    await loadFactors();
                  }, 'Two-factor authentication turned off.')
                }
              >
                Turn off
              </button>
            </div>
          </>
        ) : enrolling ? (
          <TotpEnroll
            onDone={() => {
              setEnrolling(false);
              void loadFactors();
            }}
          />
        ) : (
          <>
            <p className="muted">Protect your account with a code from an authenticator app.</p>
            <div>
              <button className="btn" onClick={() => setEnrolling(true)}>
                Set up two-factor authentication
              </button>
            </div>
          </>
        )}
      </div>
      <form
        className="card stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (password.length < 10) return;
          void run(async () => {
            const { error: e } = await supabaseBrowser().auth.updateUser({ password });
            if (e) throw e;
            await supabaseBrowser().auth.signOut({ scope: 'others' });
            setPassword('');
          }, 'Password changed. Other devices were signed out.');
        }}
      >
        <h2>Change password</h2>
        <Field label="New password" hint="At least 10 characters">
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={10}
            autoComplete="new-password"
          />
        </Field>
        <div>
          <button className="btn" disabled={busy || password.length < 10}>
            Change password
          </button>
        </div>
      </form>
      <div className="stack" style={{ marginTop: '1rem' }}>
        <Alert kind="error">{error}</Alert>
        <Alert kind="success">{notice}</Alert>
      </div>
    </>
  );
}

function ProfileTab() {
  const { me, refresh } = useApp();
  const [fullName, setFullName] = useState(me.user.full_name ?? '');
  const [phone, setPhone] = useState(me.user.phone ?? '');
  const { error, notice, busy, run } = useSaver();
  return (
    <form
      className="card stack"
      onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          await api('/me', {
            method: 'PATCH',
            body: { full_name: fullName.trim() || null, phone: phone.trim() || null },
          });
          await refresh();
        });
      }}
    >
      <Field label="Email">
        <input value={me.user.email} disabled />
      </Field>
      <div className="grid-2">
        <Field label="Full name">
          <input value={fullName} onChange={(e) => setFullName(e.target.value)} />
        </Field>
        <Field label="Mobile" hint="International format, e.g. +919876543210">
          <input value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
      </div>
      <Alert kind="error">{error}</Alert>
      <Alert kind="success">{notice}</Alert>
      <div>
        <button className="btn" disabled={busy}>
          Save
        </button>
      </div>
    </form>
  );
}

export default function SettingsPage() {
  const [tab, setTab] = useState<Tab>('organization');
  const tabs: [Tab, string][] = [
    ['organization', 'Organization'],
    ['calling', 'Calling & privacy'],
    ['security', 'Security'],
    ['profile', 'Your profile'],
  ];
  return (
    <>
      <div className="page-head">
        <h1>Settings</h1>
      </div>
      <div className="tabs" role="tablist">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            className={tab === id ? 'active' : ''}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'organization' ? <OrganizationTab /> : null}
      {tab === 'calling' ? <CallingTab /> : null}
      {tab === 'security' ? <SecurityTab /> : null}
      {tab === 'profile' ? <ProfileTab /> : null}
    </>
  );
}
