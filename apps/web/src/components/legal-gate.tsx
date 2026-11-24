'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { Me } from '@/components/app-context';
import { Alert } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

/**
 * Blocks the app until the signed-in person accepts the current legal documents.
 * Acceptance is stored with the version, time, IP and browser.
 */
export function LegalGate({
  pending,
  onDone,
}: {
  pending: Me['legal_pending'];
  onDone: () => void;
}) {
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!pending?.length) return null;

  const accept = async () => {
    setBusy(true);
    setError('');
    try {
      await api('/me/legal-acceptance', {
        method: 'POST',
        body: { docs: pending.map((p) => p.doc) },
      });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <div className="backdrop" role="dialog" aria-modal="true" aria-label="Accept our terms">
      <div className="dialog stack">
        <h2>Before you continue</h2>
        <p className="muted" style={{ margin: 0 }}>
          Please read and accept {pending.length > 1 ? 'these documents' : 'this document'}:
        </p>
        <ul style={{ margin: 0 }}>
          {pending.map((p) => (
            <li key={p.doc}>
              <Link href={p.path} target="_blank" rel="noopener">
                {p.title}
              </Link>{' '}
              <span className="small muted">version {p.version}</span>
            </li>
          ))}
        </ul>
        <label className="check">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          <span>
            I accept these on behalf of myself and my organization, and confirm I will only call
            people who have agreed to be contacted.
          </span>
        </label>
        <Alert kind="error">{error}</Alert>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" disabled={!agreed || busy} onClick={() => void accept()}>
            {busy ? 'Saving…' : 'Accept and continue'}
          </button>
        </div>
      </div>
    </div>
  );
}
