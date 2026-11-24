'use client';

import { BrandMark, useHostBranding } from '@/components/brand';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Alert, Field, StateSelect } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

const INDUSTRIES = [
  'Real estate',
  'Automotive',
  'Education',
  'Healthcare',
  'Financial services',
  'Insurance',
  'E-commerce / Retail',
  'Travel & hospitality',
  'Marketing agency',
  'Other',
];

export default function OnboardingPage() {
  const hostBrand = useHostBranding();
  const router = useRouter();
  const [name, setName] = useState('');
  const [industry, setIndustry] = useState('');
  const [stateCode, setStateCode] = useState('');
  const [gstin, setGstin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // On a partner's own domain, accounts are created by invitation from that partner.
  if (hostBrand) {
    return (
      <div className="auth-wrap">
        <div className="auth-card stack">
          <div className="brand">
            <BrandMark brand={hostBrand} />
          </div>
          <h1>Invitation needed</h1>
          <p className="muted">
            Accounts are set up by {hostBrand.name}. Ask them to send you an invitation
            {hostBrand.support_email ? ` (${hostBrand.support_email})` : ''}.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-wrap">
      <form
        className="auth-card stack"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError('');
          try {
            const result = await api<{ organization: { id: string } }>('/orgs', {
              method: 'POST',
              body: {
                name: name.trim(),
                ...(industry ? { industry } : {}),
                ...(stateCode ? { state_code: stateCode } : {}),
                ...(gstin.trim() ? { gstin: gstin.trim() } : {}),
              },
            });
            router.replace(`/app?org=${result.organization.id}`);
          } catch (err) {
            setError(errorMessage(err));
            setBusy(false);
          }
        }}
      >
        <div className="brand">
          <BrandMark brand={hostBrand} />
        </div>
        <h1>Tell us about your business</h1>
        <Field label="Business name">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            minLength={2}
            maxLength={120}
          />
        </Field>
        <Field label="Industry">
          <select value={industry} onChange={(e) => setIndustry(e.target.value)}>
            <option value="">Select…</option>
            {INDUSTRIES.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </Field>
        <Field label="State" hint="Used for GST on your invoices">
          <StateSelect value={stateCode} onChange={setStateCode} />
        </Field>
        <Field label="GSTIN (optional)">
          <input
            value={gstin}
            onChange={(e) => setGstin(e.target.value.toUpperCase())}
            maxLength={15}
            placeholder="27ABCDE1234F1Z5"
          />
        </Field>
        <Alert kind="error">{error}</Alert>
        <button className="btn block" disabled={busy}>
          {busy ? 'Creating…' : 'Continue'}
        </button>
      </form>
    </div>
  );
}
