'use client';

import { BrandMark, useHostBranding } from '@/components/brand';
import Link from 'next/link';
import { useState } from 'react';
import { Alert, Field, Turnstile, turnstileEnabled } from '@/components/ui';
import { supabaseBrowser } from '@/lib/supabase/client';

export default function ForgotPasswordPage() {
  const hostBrand = useHostBranding();
  const [email, setEmail] = useState('');
  const [captcha, setCaptcha] = useState<string>();
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="auth-card stack"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError('');
        const { error: resetError } = await supabaseBrowser().auth.resetPasswordForEmail(
          email.trim(),
          {
            redirectTo: `${window.location.origin}/auth/callback?next=/auth/reset`,
            captchaToken: captcha,
          },
        );
        setBusy(false);
        // Same message whether or not the account exists, so emails can't be probed.
        if (resetError && !/rate/i.test(resetError.message)) setError(resetError.message);
        else setSent(true);
      }}
    >
      <div className="brand">
        <BrandMark brand={hostBrand} />
      </div>
      <h1>Reset your password</h1>
      {sent ? (
        <Alert kind="success">
          If an account exists for {email.trim()}, we’ve emailed a link to reset the password.
        </Alert>
      ) : (
        <>
          <Field label="Email">
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </Field>
          <Turnstile onToken={setCaptcha} />
          <Alert kind="error">{error}</Alert>
          <button className="btn block" disabled={busy || (turnstileEnabled && !captcha)}>
            {busy ? 'Sending…' : 'Send reset link'}
          </button>
        </>
      )}
      <div className="auth-footer">
        <Link href="/login">Back to sign in</Link>
      </div>
    </form>
  );
}
