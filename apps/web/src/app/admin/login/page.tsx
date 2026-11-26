'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { TotpChallenge, TotpEnroll } from '@/components/mfa';
import { Alert, Field, Turnstile, turnstileEnabled } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { supabaseBrowser } from '@/lib/supabase/client';
import { Logo } from '@/components/logo';

type Step = 'password' | 'enroll' | 'challenge';

/**
 * Staff login: email + password, then a mandatory authenticator-app code.
 * Non-staff accounts get the same "invalid credentials" message as a wrong password.
 */
export default function AdminLoginPage() {
  const router = useRouter();
  const [step, setStep] = useState<Step>('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [captcha, setCaptcha] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const goToPanel = () => router.replace('/admin');

  /** Decide the MFA step for an already signed-in staff session. */
  const continueAsStaff = async (): Promise<boolean> => {
    try {
      const session = await api<{ mfa: { satisfied: boolean } }>('/admin/session');
      if (session.mfa.satisfied) {
        goToPanel();
        return true;
      }
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 401)) return false;
      throw err;
    }
    const { data } = await supabaseBrowser().auth.mfa.listFactors();
    setStep((data?.totp?.length ?? 0) > 0 ? 'challenge' : 'enroll');
    return true;
  };

  // If a staff member is already signed in, skip straight to the right step.
  useEffect(() => {
    (async () => {
      const { data } = await supabaseBrowser().auth.getSession();
      if (data.session) await continueAsStaff().catch(() => {});
    })();
  }, []);

  return (
    <div className="auth-wrap">
      <div className="auth-card admin stack">
        <div className="row between">
          <div className="brand" style={{ margin: 0 }}>
            <Logo size={24} />
          </div>
          <span className="admin-badge">ADMIN</span>
        </div>

        {step === 'password' ? (
          <form
            className="stack"
            onSubmit={async (event) => {
              event.preventDefault();
              setBusy(true);
              setError('');
              const supabase = supabaseBrowser();
              const { error: signInError } = await supabase.auth.signInWithPassword({
                email: email.trim(),
                password,
                options: { captchaToken: captcha },
              });
              if (signInError) {
                setBusy(false);
                setError('Invalid email or password.');
                return;
              }
              try {
                const isStaff = await continueAsStaff();
                if (!isStaff) {
                  await supabase.auth.signOut();
                  setError('Invalid email or password.');
                }
              } catch {
                setError('Could not reach the server. Please try again.');
              }
              setBusy(false);
            }}
          >
            <h1>Staff sign in</h1>
            <Field label="Email">
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="username"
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
            <Turnstile onToken={setCaptcha} />
            <Alert kind="error">{error}</Alert>
            <button className="btn block" disabled={busy || (turnstileEnabled && !captcha)}>
              {busy ? 'Signing in…' : 'Continue'}
            </button>
          </form>
        ) : null}

        {step === 'enroll' ? (
          <>
            <Alert kind="warning">
              Two-factor authentication is required for the admin panel. Set it up now.
            </Alert>
            <TotpEnroll title="Set up your authenticator" onDone={goToPanel} />
          </>
        ) : null}

        {step === 'challenge' ? (
          <>
            <h1>Enter your code</h1>
            <TotpChallenge onDone={goToPanel} />
          </>
        ) : null}
      </div>
    </div>
  );
}
