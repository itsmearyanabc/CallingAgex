'use client';

import { useEffect, useRef, useState } from 'react';
import { supabaseBrowser } from '@/lib/supabase/client';
import { Alert, Field } from './ui';

/** Ask for the 6-digit code of an already-enrolled authenticator app (raises the session to aal2). */
export function TotpChallenge({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="stack"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError('');
        const supabase = supabaseBrowser();
        const { data: factors, error: listError } = await supabase.auth.mfa.listFactors();
        const factor = factors?.totp?.[0];
        if (listError || !factor) {
          setError('No authenticator app is set up for this account.');
          setBusy(false);
          return;
        }
        const { error: verifyError } = await supabase.auth.mfa.challengeAndVerify({
          factorId: factor.id,
          code: code.trim(),
        });
        if (verifyError) {
          setError('That code is not valid. Check the time on your phone and try again.');
          setBusy(false);
          return;
        }
        onDone();
      }}
    >
      <Field label="Authentication code" hint="6-digit code from your authenticator app">
        <input
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          autoFocus
          required
        />
      </Field>
      <Alert kind="error">{error}</Alert>
      <button className="btn block" disabled={busy || code.length !== 6}>
        {busy ? 'Verifying…' : 'Verify'}
      </button>
    </form>
  );
}

/** Set up an authenticator app: shows a QR code, then verifies the first code. */
export function TotpEnroll({ onDone, title }: { onDone: () => void; title?: string }) {
  const [factorId, setFactorId] = useState('');
  const [qr, setQr] = useState('');
  const [secret, setSecret] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // React dev mode mounts components twice; enrol only once per screen.
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      const supabase = supabaseBrowser();
      // Clean up half-finished enrolments from earlier attempts.
      const { data: existing } = await supabase.auth.mfa.listFactors();
      for (const factor of existing?.all ?? []) {
        if (factor.status === 'unverified')
          await supabase.auth.mfa.unenroll({ factorId: factor.id });
      }
      const { data, error: enrollError } = await supabase.auth.mfa.enroll({
        factorType: 'totp',
        friendlyName: `Authenticator ${crypto.randomUUID().slice(0, 8)}`,
      });
      if (enrollError || !data) {
        setError(enrollError?.message ?? 'Could not start setup.');
        return;
      }
      setFactorId(data.id);
      setQr(data.totp.qr_code);
      setSecret(data.totp.secret);
    })();
  }, []);

  return (
    <form
      className="stack"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError('');
        const { error: verifyError } = await supabaseBrowser().auth.mfa.challengeAndVerify({
          factorId,
          code: code.trim(),
        });
        if (verifyError) {
          setError('That code is not valid. Try the newest code from the app.');
          setBusy(false);
          return;
        }
        onDone();
      }}
    >
      {title ? <h2>{title}</h2> : null}
      <p className="muted small">
        Scan this QR code with Google Authenticator, Microsoft Authenticator, Authy or 1Password,
        then enter the 6-digit code it shows.
      </p>
      {qr ? (
        <div className="row" style={{ alignItems: 'flex-start' }}>
          <img className="qr" src={qr} alt="QR code for your authenticator app" />
          <div className="small">
            <div className="muted">Can’t scan? Enter this key:</div>
            <div className="mono" style={{ wordBreak: 'break-all' }}>
              {secret}
            </div>
          </div>
        </div>
      ) : (
        !error && <p className="muted">Preparing…</p>
      )}
      <Field label="Code from the app">
        <input
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          required
        />
      </Field>
      <Alert kind="error">{error}</Alert>
      <button className="btn block" disabled={busy || !factorId || code.length !== 6}>
        {busy ? 'Verifying…' : 'Turn on two-factor authentication'}
      </button>
    </form>
  );
}

/** Returns whether this session still needs a second factor (has a TOTP factor but is aal1). */
export async function needsSecondFactor(): Promise<boolean> {
  const { data } = await supabaseBrowser().auth.mfa.getAuthenticatorAssuranceLevel();
  return data?.nextLevel === 'aal2' && data.currentLevel !== 'aal2';
}
