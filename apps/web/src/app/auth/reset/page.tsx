'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Alert, Field } from '@/components/ui';
import { supabaseBrowser } from '@/lib/supabase/client';
import { Logo } from '@/components/logo';

export default function ResetPasswordPage() {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  return (
    <div className="auth-wrap">
      <form
        className="auth-card stack"
        onSubmit={async (event) => {
          event.preventDefault();
          setError('');
          if (password.length < 10) return setError('Use at least 10 characters.');
          if (password !== confirm) return setError('The two passwords do not match.');
          setBusy(true);
          const supabase = supabaseBrowser();
          const { error: updateError } = await supabase.auth.updateUser({ password });
          if (updateError) {
            setBusy(false);
            return setError(updateError.message);
          }
          // Sign out other devices after a password change.
          await supabase.auth.signOut({ scope: 'others' });
          router.replace('/app');
        }}
      >
        <div className="brand">
          <Logo size={24} />
        </div>
        <h1>Choose a new password</h1>
        <Field label="New password" hint="At least 10 characters">
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            required
          />
        </Field>
        <Field label="Confirm new password">
          <input
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="new-password"
            required
          />
        </Field>
        <Alert kind="error">{error}</Alert>
        <button className="btn block" disabled={busy}>
          {busy ? 'Saving…' : 'Save password'}
        </button>
      </form>
    </div>
  );
}
