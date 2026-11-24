'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useStaff } from '@/components/admin-context';
import { Alert, Badge, ConfirmDialog, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Call {
  id: string;
  org_id: string;
  org_name: string;
  origin: string;
  to_number: string;
  status: string;
  duration_seconds: number | null;
  billed_minutes: number;
  billing_state: string;
  billing_note: string | null;
  provider_created_at: string;
  campaign_name: string | null;
  agent_name: string | null;
}

export default function AdminCallsPage() {
  const staff = useStaff();
  const [state, setState] = useState('review');
  const [calls, setCalls] = useState<Call[]>();
  const [resolving, setResolving] = useState<{
    call: Call;
    action: 'charge' | 'no_charge' | 'internal';
  } | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setCalls(
        (await api<{ calls: Call[] }>(`/admin/calls${state ? `?billing_state=${state}` : ''}`))
          .calls,
      );
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [state]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Calls & billing review</h1>
          <p className="muted">
            Calls the system could not bill automatically (e.g. started from the studio, or answered
            with no duration) wait here for a decision.
          </p>
        </div>
        <select value={state} onChange={(e) => setState(e.target.value)} style={{ width: 'auto' }}>
          <option value="review">Needs review</option>
          <option value="">All recent calls</option>
          <option value="settled">Billed</option>
          <option value="not_billable">Not billed</option>
          <option value="internal">Internal</option>
        </select>
      </div>
      <Alert kind="error">{error}</Alert>
      <div className="card">
        {!calls ? (
          <Spinner />
        ) : calls.length === 0 ? (
          <div className="empty">Nothing here.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Organization</th>
                  <th>Call</th>
                  <th>Billing</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {calls.map((c) => (
                  <tr key={c.id}>
                    <td className="small">{formatDate(c.provider_created_at)}</td>
                    <td className="small">
                      <Link href={`/admin/orgs/${c.org_id}`}>{c.org_name}</Link>
                      <div className="muted">{c.campaign_name ?? c.origin}</div>
                    </td>
                    <td className="small">
                      <span className="mono">{c.to_number}</span> · {c.status.replace('_', ' ')} ·{' '}
                      {c.duration_seconds != null ? `${c.duration_seconds}s` : '—'}
                    </td>
                    <td className="small">
                      <Badge value={c.billing_state} />{' '}
                      {c.billed_minutes ? `${c.billed_minutes} min` : ''}
                      {c.billing_note ? <div className="muted">{c.billing_note}</div> : null}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {c.billing_state === 'review' && staff.can('purchases.confirm') ? (
                        <div className="row" style={{ justifyContent: 'flex-end' }}>
                          <button
                            className="btn small"
                            onClick={() => setResolving({ call: c, action: 'charge' })}
                          >
                            Charge
                          </button>
                          <button
                            className="btn secondary small"
                            onClick={() => setResolving({ call: c, action: 'no_charge' })}
                          >
                            Don’t charge
                          </button>
                          <button
                            className="btn ghost small"
                            onClick={() => setResolving({ call: c, action: 'internal' })}
                          >
                            Internal
                          </button>
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {resolving ? (
        <ConfirmDialog
          title={
            resolving.action === 'charge'
              ? 'Charge this call to the customer?'
              : resolving.action === 'internal'
                ? 'Mark as internal?'
                : 'Don’t charge?'
          }
          message={
            resolving.action === 'charge'
              ? `${resolving.call.duration_seconds ? Math.ceil(resolving.call.duration_seconds / 60) : 0} minutes will be taken from ${resolving.call.org_name}'s wallet.`
              : 'The customer is not charged. The provider cost stays on ARMEDIAS’s books.'
          }
          confirmLabel="Confirm"
          requireReason
          onClose={() => setResolving(null)}
          onConfirm={async (reason) => {
            await api(`/admin/calls/${resolving.call.id}/resolve`, {
              method: 'POST',
              body: { action: resolving.action, reason },
            });
            await load();
          }}
        />
      ) : null}
    </>
  );
}
