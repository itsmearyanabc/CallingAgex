'use client';

import { useEffect, useState } from 'react';
import { useStaff } from '@/components/admin-context';
import { Alert, Field, Spinner, StateSelect } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface PlatformSettings {
  company_legal_name: string | null;
  company_gstin: string | null;
  company_state_code: string | null;
  company_address: Record<string, string> | null;
  bank_details: Record<string, string> | null;
  receipt_prefix: string;
  support_email: string | null;
  default_rate_paise: number;
  gst_rate_bp: number;
  max_orgs_per_user: number;
}

export default function AdminSettingsPage() {
  const staff = useStaff();
  const editable = staff.can('settings.manage');
  const [form, setForm] = useState<PlatformSettings>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ settings: PlatformSettings }>('/admin/platform-settings')
      .then((d) => setForm(d.settings))
      .catch((err) => setError(errorMessage(err)));
  }, []);

  if (!form) return error ? <Alert kind="error">{error}</Alert> : <Spinner />;
  const address = form.company_address ?? {};
  const bank = form.bank_details ?? {};
  const setAddress = (k: string, v: string) =>
    setForm({ ...form, company_address: { ...address, [k]: v } });
  const setBank = (k: string, v: string) => setForm({ ...form, bank_details: { ...bank, [k]: v } });
  const clean = (obj: Record<string, string>) => {
    const entries = Object.entries(obj).filter(([, v]) => v.trim());
    return entries.length ? Object.fromEntries(entries.map(([k, v]) => [k, v.trim()])) : null;
  };

  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        setNotice('');
        try {
          const res = await api<{ settings: PlatformSettings }>('/admin/platform-settings', {
            method: 'PATCH',
            body: {
              company_legal_name: form.company_legal_name?.trim() || null,
              company_gstin: form.company_gstin?.trim() || null,
              company_state_code: form.company_state_code || null,
              company_address: clean(address),
              bank_details: clean(bank),
              receipt_prefix: form.receipt_prefix.trim().toUpperCase(),
              support_email: form.support_email?.trim() || null,
              default_rate_paise: Math.round(Number(form.default_rate_paise)),
              gst_rate_bp: Math.round(Number(form.gst_rate_bp)),
              max_orgs_per_user: Number(form.max_orgs_per_user),
            },
          });
          setForm(res.settings);
          setNotice('Settings saved.');
        } catch (err) {
          setError(errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="page-head">
        <div>
          <h1>Platform settings</h1>
          <p className="muted">Company details printed on receipts, and platform-wide defaults.</p>
        </div>
      </div>
      <fieldset disabled={!editable} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="card stack">
          <h2>Company</h2>
          <div className="grid-2">
            <Field label="Legal name">
              <input
                value={form.company_legal_name ?? ''}
                onChange={(e) => setForm({ ...form, company_legal_name: e.target.value })}
              />
            </Field>
            <Field label="GSTIN">
              <input
                value={form.company_gstin ?? ''}
                onChange={(e) => setForm({ ...form, company_gstin: e.target.value.toUpperCase() })}
                maxLength={15}
              />
            </Field>
            <Field label="State (GST)">
              <StateSelect
                value={form.company_state_code ?? ''}
                onChange={(v) => setForm({ ...form, company_state_code: v })}
              />
            </Field>
            <Field label="Support email">
              <input
                type="email"
                value={form.support_email ?? ''}
                onChange={(e) => setForm({ ...form, support_email: e.target.value })}
              />
            </Field>
            <Field label="Address line 1">
              <input
                value={address.line1 ?? ''}
                onChange={(e) => setAddress('line1', e.target.value)}
              />
            </Field>
            <Field label="City, State, PIN">
              <input
                value={address.city ?? ''}
                onChange={(e) => setAddress('city', e.target.value)}
              />
            </Field>
          </div>
        </div>
        <div className="card stack">
          <h2>Payment details shown to customers</h2>
          <p className="muted small">
            Shown when a customer requests a minute purchase (until online payments arrive).
          </p>
          <div className="grid-2">
            <Field label="UPI ID">
              <input value={bank.upi ?? ''} onChange={(e) => setBank('upi', e.target.value)} />
            </Field>
            <Field label="Account name">
              <input
                value={bank.account_name ?? ''}
                onChange={(e) => setBank('account_name', e.target.value)}
              />
            </Field>
            <Field label="Account number">
              <input
                value={bank.account_number ?? ''}
                onChange={(e) => setBank('account_number', e.target.value)}
              />
            </Field>
            <Field label="IFSC">
              <input
                value={bank.ifsc ?? ''}
                onChange={(e) => setBank('ifsc', e.target.value.toUpperCase())}
              />
            </Field>
          </div>
        </div>
        <div className="card stack">
          <h2>Defaults</h2>
          <div className="grid-2">
            <Field label="Default price per minute (₹)" hint="Before GST">
              <input
                type="number"
                step="0.01"
                min={0.01}
                value={form.default_rate_paise / 100}
                onChange={(e) =>
                  setForm({ ...form, default_rate_paise: Math.round(Number(e.target.value) * 100) })
                }
              />
            </Field>
            <Field label="GST rate (%)">
              <input
                type="number"
                step="0.01"
                min={0}
                max={100}
                value={form.gst_rate_bp / 100}
                onChange={(e) =>
                  setForm({ ...form, gst_rate_bp: Math.round(Number(e.target.value) * 100) })
                }
              />
            </Field>
            <Field label="Receipt number prefix">
              <input
                value={form.receipt_prefix}
                onChange={(e) => setForm({ ...form, receipt_prefix: e.target.value.toUpperCase() })}
                maxLength={10}
              />
            </Field>
            <Field label="Organizations a user can create">
              <input
                type="number"
                min={1}
                max={100}
                value={form.max_orgs_per_user}
                onChange={(e) => setForm({ ...form, max_orgs_per_user: Number(e.target.value) })}
              />
            </Field>
          </div>
        </div>
      </fieldset>
      <Alert kind="error">{error}</Alert>
      <Alert kind="success">{notice}</Alert>
      {editable ? (
        <div>
          <button className="btn" disabled={busy}>
            {busy ? 'Saving…' : 'Save settings'}
          </button>
        </div>
      ) : (
        <p className="muted small">Only super admins can change platform settings.</p>
      )}
    </form>
  );
}
