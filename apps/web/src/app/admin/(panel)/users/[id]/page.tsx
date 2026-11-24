'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useStaff } from '@/components/admin-context';
import { AuditTable } from '@/components/audit-table';
import { Alert, Badge, ConfirmDialog, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Detail {
  user: {
    id: string;
    email: string;
    created_at: string;
    last_sign_in_at: string | null;
    email_confirmed_at: string | null;
  };
  mfa_factors: { id: string; type: string; status: string }[];
  profile: { full_name: string | null; phone: string | null; last_seen_at: string | null } | null;
  organizations: { id: string; name: string; status: string; role: string }[];
  staff: { role: string; is_active: boolean } | null;
}

export default function AdminUserDetailPage() {
  const { id } = useParams<{ id: string }>();
  const staff = useStaff();
  const [data, setData] = useState<Detail>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [resetting, setResetting] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api<Detail>(`/admin/users/${id}`));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <Alert kind="error">{error}</Alert>;
  if (!data) return <Spinner />;
  const verifiedFactors = data.mfa_factors.filter((f) => f.status === 'verified');

  return (
    <>
      <div className="page-head">
        <div>
          <div className="small">
            <Link href="/admin/users">← Users</Link>
          </div>
          <h1>{data.user.email}</h1>
          <div className="row">
            {data.staff?.is_active ? <Badge value={data.staff.role} /> : null}
            {data.user.email_confirmed_at ? <Badge value="verified" /> : <Badge value="pending" />}
          </div>
        </div>
        {staff.can('users.support') &&
        verifiedFactors.length > 0 &&
        data.user.id !== staff.user_id ? (
          <button className="btn secondary" onClick={() => setResetting(true)}>
            Reset two-factor authentication
          </button>
        ) : null}
      </div>
      <Alert kind="success">{notice}</Alert>

      <div className="card">
        <h2>Account</h2>
        <dl className="details">
          <dt>Name</dt>
          <dd>{data.profile?.full_name ?? '—'}</dd>
          <dt>Mobile</dt>
          <dd>{data.profile?.phone ?? '—'}</dd>
          <dt>Signed up</dt>
          <dd>{formatDate(data.user.created_at)}</dd>
          <dt>Last sign-in</dt>
          <dd>{formatDate(data.user.last_sign_in_at)}</dd>
          <dt>Two-factor</dt>
          <dd>{verifiedFactors.length ? `On (${verifiedFactors.length} app)` : 'Off'}</dd>
          <dt>User ID</dt>
          <dd className="mono">{data.user.id}</dd>
        </dl>
      </div>

      <div className="card">
        <h2>Organizations</h2>
        {data.organizations.length === 0 ? (
          <div className="empty">Not a member of any organization yet.</div>
        ) : (
          <table>
            <tbody>
              {data.organizations.map((o) => (
                <tr key={o.id}>
                  <td>
                    <Link href={`/admin/orgs/${o.id}`}>{o.name}</Link>
                  </td>
                  <td>
                    <Badge value={o.role} />
                  </td>
                  <td>
                    <Badge value={o.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card">
        <h2>Actions by this user</h2>
        <AuditTable basePath={`/admin/audit-logs?actor_user_id=${data.user.id}&limit=20`} showOrg />
      </div>

      {resetting ? (
        <ConfirmDialog
          title="Reset two-factor authentication?"
          message={`${data.user.email} will be able to sign in with just their password and set up a new authenticator. Only do this after verifying who they are.`}
          confirmLabel="Reset"
          danger
          requireReason
          onClose={() => setResetting(false)}
          onConfirm={async (reason) => {
            await api(`/admin/users/${data.user.id}/reset-mfa`, {
              method: 'POST',
              body: { reason },
            });
            setNotice('Two-factor authentication was reset.');
            await load();
          }}
        />
      ) : null}
    </>
  );
}
