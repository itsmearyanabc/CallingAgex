'use client';

import { BrandMark, useHostBranding } from '@/components/brand';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Alert, Field, safeNext, Turnstile, turnstileEnabled } from '@/components/ui';
import { supabaseBrowser } from '@/lib/supabase/client';

function SignupForm() {
  const hostBrand = useHostBranding();
  const params = useSearchParams();
  const next = safeNext(params.get('next'), '/onboarding');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [captcha, setCaptcha] = useState<string>();
  const [error, setError] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [busy, setBusy] = useState(false);

  // On a partner's own domain, accounts are created by invitation from that partner.
  if (hostBrand) {
    return (
      <div className="stack">
        <div className="brand">
          <BrandMark brand={hostBrand} />
        </div>
        <h1>Invitation needed</h1>
        <p className="muted">
          Accounts are set up by {hostBrand.name}. Ask them to send you an invitation
          {hostBrand.support_email ? ` (${hostBrand.support_email})` : ''}.
        </p>
      </div>
    );
  }

  if (sentTo) {
    return (
      <div className="auth-card stack">
        <div className="brand">
          <BrandMark brand={hostBrand} />
        </div>
        <h1>Check your email</h1>
        <p>
          We sent a confirmation link to <strong>{sentTo}</strong>. Open it to activate your
          account.
        </p>
        <p className="muted small">No email? Check spam, or wait a minute and sign up again.</p>
      </div>
    );
  }

  return (
    <form
      className="auth-card stack"
      onSubmit={async (event) => {
        event.preventDefault();
        setError('');
        if (password.length < 10) {
          setError('Use at least 10 characters for your password.');
          return;
        }
        setBusy(true);
        const { error: signUpError } = await supabaseBrowser().auth.signUp({
          email: email.trim(),
          password,
          options: {
            emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(next)}`,
            data: { full_name: fullName.trim() },
            captchaToken: captcha,
          },
        });
        setBusy(false);
        if (signUpError) {
          setError(signUpError.message);
          return;
        }
        setSentTo(email.trim());
      }}
    >
      <div className="brand">
        <BrandMark brand={hostBrand} />
      </div>
      <h1>Create your account</h1>
      <Field label="Full name">
        <input
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          autoComplete="name"
          required
        />
      </Field>
      <Field label="Work email">
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="email"
          required
        />
      </Field>
      <Field label="Password" hint="At least 10 characters">
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
          minLength={10}
          required
        />
      </Field>
      <label className="check">
        <input
          type="checkbox"
          checked={agreed}
          onChange={(e) => setAgreed(e.target.checked)}
          required
        />
        <span>
          I agree to the{' '}
          <Link href="/legal/terms" target="_blank">
            Terms of Service
          </Link>
          ,{' '}
          <Link href="/legal/privacy" target="_blank">
            Privacy Policy
          </Link>
          ,{' '}
          <Link href="/legal/acceptable-use" target="_blank">
            Acceptable Use Policy
          </Link>{' '}
          and{' '}
          <Link href="/legal/refunds" target="_blank">
            Refund Policy
          </Link>
          , and confirm I will only call people who have consented to be contacted.
        </span>
      </label>
      <Turnstile onToken={setCaptcha} />
      <Alert kind="error">{error}</Alert>
      <button className="btn block" disabled={busy || !agreed || (turnstileEnabled && !captcha)}>
        {busy ? 'Creating account…' : 'Create account'}
      </button>
      <div className="auth-footer">
        Already have an account?{' '}
        <Link href={`/login?next=${encodeURIComponent(next)}`}>Sign in</Link>
      </div>
    </form>
  );
}

export default function SignupPage() {
  return (
    <Suspense>
      <SignupForm />
    </Suspense>
  );
}
