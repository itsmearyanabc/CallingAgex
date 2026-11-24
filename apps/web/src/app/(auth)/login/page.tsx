'use client';

import { BrandMark, useHostBranding } from '@/components/brand';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { needsSecondFactor, TotpChallenge } from '@/components/mfa';
import { Alert, Field, safeNext, Turnstile, turnstileEnabled } from '@/components/ui';
import { supabaseBrowser } from '@/lib/supabase/client';

function LoginForm() {
  const hostBrand = useHostBranding();
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get('next'));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [captcha, setCaptcha] = useState<string>();
  const [error, setError] = useState(params.get('error') ?? '');
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<'password' | 'mfa'>('password');

  const finish = () => {
    router.replace(next);
    router.refresh();
  };

  if (step === 'mfa') {
    return (
      <div className="auth-card stack">
        <div className="brand">
          <BrandMark brand={hostBrand} />
        </div>
        <h1>Two-factor authentication</h1>
        <TotpChallenge onDone={finish} />
      </div>
    );
  }

  return (
    <form
      className="auth-card stack"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError('');
        const { error: signInError } = await supabaseBrowser().auth.signInWithPassword({
          email: email.trim(),
          password,
          options: { captchaToken: captcha },
        });
        if (signInError) {
          setBusy(false);
          setError(
            /confirm/i.test(signInError.message)
              ? 'Please confirm your email first — check your inbox for the link.'
              : 'Incorrect email or password.',
          );
          return;
        }
        if (await needsSecondFactor()) {
          setBusy(false);
          setStep('mfa');
          return;
        }
        finish();
      }}
    >
      <div className="brand">
        <BrandMark brand={hostBrand} />
      </div>
      <h1>Sign in</h1>
      <Field label="Email">
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="email"
          required
        />
      </Field>
      <Field label="Password">
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          required
        />
      </Field>
      <div className="row between small">
        <Link href="/forgot-password">Forgot password?</Link>
      </div>
      <Turnstile onToken={setCaptcha} />
      <Alert kind="error">{error}</Alert>
      <button className="btn block" disabled={busy || (turnstileEnabled && !captcha)}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
      {hostBrand === null ? (
        <div className="auth-footer">
          New to Calling Agex?{' '}
          <Link href={`/signup?next=${encodeURIComponent(next)}`}>Create an account</Link>
        </div>
      ) : null}
    </form>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
