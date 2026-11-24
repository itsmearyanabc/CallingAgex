'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useStaff } from '@/components/admin-context';
import { AdminOrgBilling } from '@/components/admin-org-billing';
import { AuditTable } from '@/components/audit-table';
import { OrgApiAccess } from '@/components/org-api-access';
import { OrgResellerToggle } from '@/components/org-reseller-toggle';
import { OrgNotes } from '@/components/org-notes';
import { Alert, Badge, ConfirmDialog, formatDate, GST_STATES, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Detail {
  organization: {
    id: string;
    name: string;
    slug: string;
    type: string;
    status: string;
    industry: string | null;
    state_code: string | null;
    gstin: string | null;
    billing_name: string | null;
    suspended_reason: string | null;
    promotional_allowed: boolean;
    created_at: string;
  };
  settings: Record<string, unknown> | null;
  members: {
    user_id: string;
    role: string;
    email: string | null;
    full_name: string | null;
    joined_at: string;
    last_seen_at: string | null;
  }[];
}

export default function AdminOrgDetailPage() {
  const { id } = useParams<{ id: string }>();
  const staff = useStaff();
  const [data, setData] = useState<Detail>();
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<'suspend' | 'unsuspend' | 'promo' | null>(null);
  const [auditKey, setAuditKey] = useState(0);

  const load = useCallback(async () => {
    try {
      setData(await api<Detail>(`/admin/orgs/${id}`));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <Alert kind="error">{error}</Alert>;
  if (!data) return <Spinner />;
  const org = data.organization;
  const state = GST_STATES.find(([code]) => code === org.state_code)?.[1];

  return (
    <>
      <div className="page-head">
        <div>
          <div className="small">
            <Link href="/admin/orgs">← Organizations</Link>
          </div>
          <h1>{org.name}</h1>
          <div className="row">
            <Badge value={org.status} />
            <span className="muted small mono">{org.slug}</span>
          </div>
        </div>
        {staff.can('orgs.suspend') ? (
          org.status === 'active' ? (
            <button className="btn danger" onClick={() => setDialog('suspend')}>
              Suspend
            </button>
          ) : org.status === 'suspended' ? (
            <button className="btn" onClick={() => setDialog('unsuspend')}>
              Unsuspend
            </button>
          ) : null
        ) : null}
      </div>

      {org.status === 'suspended' && org.suspended_reason ? (
        <div style={{ marginBottom: '1rem' }}>
          <Alert kind="error">Suspended: {org.suspended_reason}</Alert>
        </div>
      ) : null}

      <div className="card">
        <h2>Details</h2>
        <dl className="details">
          <dt>Industry</dt>
          <dd>{org.industry ?? '—'}</dd>
          <dt>State</dt>
          <dd>{state ? `${state} (${org.state_code})` : '—'}</dd>
          <dt>GSTIN</dt>
          <dd className="mono">{org.gstin ?? '—'}</dd>
          <dt>Billing name</dt>
          <dd>{org.billing_name ?? '—'}</dd>
          <dt>Type</dt>
          <dd>
            <OrgResellerToggle
              orgId={org.id}
              type={org.type}
              canEdit={staff.can('orgs.entitlements')}
              onChanged={() => {
                void load();
                setAuditKey((k) => k + 1);
              }}
            />
          </dd>
          <dt>Created</dt>
          <dd>{formatDate(org.created_at)}</dd>
          <dt>Promotional calls</dt>
          <dd>
            {org.promotional_allowed ? 'Allowed (DLT verified)' : 'Not allowed'}{' '}
            {staff.can('orgs.suspend') ? (
              <button className="btn ghost small" onClick={() => setDialog('promo')}>
                {org.promotional_allowed ? 'Disable' : 'Enable'}
              </button>
            ) : null}
          </dd>
          <dt>API access</dt>
          <dd>
            <OrgApiAccess
              orgId={org.id}
              canEdit={staff.can('orgs.entitlements')}
              onChanged={() => setAuditKey((k) => k + 1)}
            />
          </dd>
          <dt>Organization ID</dt>
          <dd className="mono">{org.id}</dd>
        </dl>
      </div>

      <div className="card" style={{ padding: 0, border: 0, boxShadow: 'none' }}>
        <AdminOrgBilling orgId={org.id} />
      </div>

      <div className="card">
        <h2>Members ({data.members.length})</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Person</th>
                <th>Role</th>
                <th>Joined</th>
                <th>Last seen</th>
              </tr>
            </thead>
            <tbody>
              {data.members.map((m) => (
                <tr key={m.user_id}>
                  <td>
                    <Link href={`/admin/users/${m.user_id}`}>{m.email ?? m.user_id}</Link>
                    {m.full_name ? <div className="small muted">{m.full_name}</div> : null}
                  </td>
                  <td>
                    <Badge value={m.role} />
                  </td>
                  <td className="small muted">{formatDate(m.joined_at)}</td>
                  <td className="small muted">{formatDate(m.last_seen_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <OrgNotes
        orgId={org.id}
        canEdit={staff.can('users.support')}
        onChanged={() => setAuditKey((k) => k + 1)}
      />
      <div className="card">
        <h2>Activity</h2>
        <AuditTable key={auditKey} basePath={`/admin/audit-logs?org_id=${org.id}&limit=25`} />
      </div>

      {dialog === 'promo' ? (
        <ConfirmDialog
          title={
            org.promotional_allowed ? 'Disable promotional calls?' : 'Enable promotional calls?'
          }
          message={
            org.promotional_allowed
              ? 'New promotional campaigns will be blocked.'
              : 'Only enable after checking the customer is registered on DLT for promotional voice calls and uses the right number series.'
          }
          confirmLabel={org.promotional_allowed ? 'Disable' : 'Enable'}
          requireReason
          onClose={() => setDialog(null)}
          onConfirm={async (reason) => {
            await api(`/admin/orgs/${org.id}/promotional`, {
              method: 'POST',
              body: { allowed: !org.promotional_allowed, reason },
            });
            await load();
            setAuditKey((k) => k + 1);
          }}
        />
      ) : dialog ? (
        <ConfirmDialog
          title={dialog === 'suspend' ? `Suspend ${org.name}?` : `Unsuspend ${org.name}?`}
          message={
            dialog === 'suspend'
              ? 'Members keep read-only access. They cannot make changes, start calls or invite people until unsuspended.'
              : 'Members regain full access.'
          }
          confirmLabel={dialog === 'suspend' ? 'Suspend' : 'Unsuspend'}
          danger={dialog === 'suspend'}
          requireReason
          onClose={() => setDialog(null)}
          onConfirm={async (reason) => {
            await api(`/admin/orgs/${org.id}/${dialog}`, { method: 'POST', body: { reason } });
            await load();
            setAuditKey((k) => k + 1);
          }}
        />
      ) : null}
    </>
  );
}
