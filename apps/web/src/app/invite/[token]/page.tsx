'use client';

import { BrandMark, useHostBranding } from '@/components/brand';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Alert, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { supabaseBrowser } from '@/lib/supabase/client';

interface Preview {
  organization_name: string;
  role: string;
  email_hint: string;
  status: 'valid' | 'expired' | 'revoked' | 'accepted';
}

export default function InvitePage() {
  const hostBrand = useHostBranding();
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const [preview, setPreview] = useState<Preview>();
  const [signedInAs, setSignedInAs] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        setPreview(
          await api<Preview>(`/invitations/preview?token=${encodeURIComponent(token)}`, {
            auth: false,
          }),
        );
      } catch (err) {
        setError(errorMessage(err));
      }
      const { data } = await supabaseBrowser().auth.getUser();
      setSignedInAs(data.user?.email ?? null);
    })();
  }, [token]);

  const here = `/invite/${token}`;

  return (
    <div className="auth-wrap">
      <div className="auth-card stack">
        <div className="brand">
          <BrandMark brand={hostBrand} />
        </div>
        {!preview && !error ? <Spinner /> : null}
        <Alert kind="error">{error}</Alert>
        {preview ? (
          <>
            <h1>Join {preview.organization_name}</h1>
            <p>
              You’ve been invited as <strong>{preview.role}</strong>. This invitation is for{' '}
              <strong>{preview.email_hint}</strong>.
            </p>
            {preview.status !== 'valid' ? (
              <Alert kind="warning">
                {preview.status === 'expired'
                  ? 'This invitation has expired. Ask the person who invited you to send a new one.'
                  : preview.status === 'revoked'
                    ? 'This invitation was cancelled.'
                    : 'This invitation has already been used.'}
              </Alert>
            ) : signedInAs ? (
              <>
                <p className="muted small">Signed in as {signedInAs}.</p>
                <button
                  className="btn block"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setError('');
                    try {
                      const result = await api<{ organization_id: string }>('/invitations/accept', {
                        method: 'POST',
                        body: { token },
                      });
                      router.replace(`/app?org=${result.organization_id}`);
                    } catch (err) {
                      setError(errorMessage(err));
                      setBusy(false);
                    }
                  }}
                >
                  {busy ? 'Joining…' : 'Accept invitation'}
                </button>
                <button
                  className="btn ghost block"
                  onClick={async () => {
                    await supabaseBrowser().auth.signOut();
                    setSignedInAs(null);
                  }}
                >
                  Use a different account
                </button>
              </>
            ) : (
              <div className="stack">
                <Link className="btn block" href={`/signup?next=${encodeURIComponent(here)}`}>
                  Create an account
                </Link>
                <Link
                  className="btn secondary block"
                  href={`/login?next=${encodeURIComponent(here)}`}
                >
                  I already have an account
                </Link>
              </div>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
