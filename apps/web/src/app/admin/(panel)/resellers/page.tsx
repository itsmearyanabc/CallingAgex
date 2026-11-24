'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useStaff } from '@/components/admin-context';
import { Alert, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Row {
  id: string;
  name: string;
  status: string;
  brand_name: string | null;
  custom_domain: string | null;
  domain_status: string | null;
  domain_note: string | null;
  available_minutes: number;
  clients: number;
  client_minutes: number;
}

export default function AdminResellersPage() {
  const staff = useStaff();
  const [rows, setRows] = useState<Row[]>();
  const [target, setTarget] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const d = await api<{ resellers: Row[]; cname_target: string | null }>('/admin/resellers');
      setRows(d.resellers);
      setTarget(d.cname_target);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const review = async (r: Row, status: 'active' | 'failed') => {
    const note =
      status === 'failed'
        ? window.prompt('Why? (shown to the reseller)', 'CNAME record not found')
        : null;
    if (status === 'failed' && note === null) return;
    try {
      await api(`/admin/resellers/${r.id}/domain`, {
        method: 'PATCH',
        body: { status, note: note || undefined },
      });
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Resellers</h1>
          <p className="muted">
            White-label partners. Make an organization a reseller from its page (after the partner
            agreement is signed).
          </p>
        </div>
      </div>
      <Alert kind="info">
        Activating a custom domain: (1) add it as a custom hostname in Cloudflare for SaaS on the
        callingagex zone{target ? ` (fallback origin ${target})` : ''}; (2) add it to the custom
        domains file in nginx and reload; (3) add <code>https://domain/**</code> to Supabase Auth
        redirect URLs; then mark it active here. See docs/STAGE_11_STATUS.md.
      </Alert>
      <Alert kind="error">{error}</Alert>
      {!rows ? <Spinner /> : null}
      {rows?.length === 0 ? <div className="card muted">No resellers yet.</div> : null}
      {rows?.length ? (
        <div className="card">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Partner</th>
                  <th>Brand</th>
                  <th>Clients</th>
                  <th>Wholesale minutes</th>
                  <th>With clients</th>
                  <th>Custom domain</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/admin/orgs/${r.id}`}>{r.name}</Link>
                      {r.status !== 'active' ? <span className="badge red">{r.status}</span> : null}
                    </td>
                    <td>{r.brand_name ?? <span className="muted">not set</span>}</td>
                    <td>{r.clients}</td>
                    <td>{r.available_minutes.toLocaleString('en-IN')}</td>
                    <td>{r.client_minutes.toLocaleString('en-IN')}</td>
                    <td>
                      {r.custom_domain ? (
                        <>
                          <span className="mono">{r.custom_domain}</span>{' '}
                          <span
                            className={`badge ${r.domain_status === 'active' ? 'green' : r.domain_status === 'failed' ? 'red' : 'amber'}`}
                          >
                            {r.domain_status}
                          </span>
                          {staff.can('orgs.entitlements') && r.domain_status !== 'active' ? (
                            <div className="row" style={{ gap: '0.3rem', marginTop: '0.3rem' }}>
                              <button
                                className="btn small"
                                onClick={() => void review(r, 'active')}
                              >
                                Mark active
                              </button>
                              <button
                                className="btn secondary small"
                                onClick={() => void review(r, 'failed')}
                              >
                                Reject
                              </button>
                            </div>
                          ) : null}
                          {r.domain_note ? (
                            <div className="small muted">{r.domain_note}</div>
                          ) : null}
                        </>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </>
  );
}
