'use client';

import {
  can,
  canChangeMemberRole,
  canRemoveMember,
  ORG_ROLES,
  roleRank,
  type OrgRole,
} from '@agex/shared/permissions';
import { useCallback, useEffect, useState } from 'react';
import { useApp } from '@/components/app-context';
import {
  Alert,
  Badge,
  ConfirmDialog,
  CopyButton,
  Field,
  formatDate,
  Spinner,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Member {
  user_id: string;
  role: OrgRole;
  email: string | null;
  full_name: string | null;
  joined_at: string;
}
interface Invitation {
  id: string;
  email: string;
  role: OrgRole;
  expires_at: string;
  expired: boolean;
  invited_by_email: string | null;
}

export default function TeamPage() {
  const { me, org, refresh } = useApp();
  const [members, setMembers] = useState<Member[]>();
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<OrgRole>('member');
  const [inviteLink, setInviteLink] = useState('');
  const [confirm, setConfirm] = useState<null | {
    kind: 'remove' | 'transfer' | 'leave';
    member: Member;
  }>(null);
  const canManage = can(org.role, 'members.manage');
  const writable = org.status === 'active';

  const load = useCallback(async () => {
    try {
      const data = await api<{ members: Member[] }>(`/orgs/${org.id}/members`);
      setMembers(data.members);
      if (can(org.role, 'members.manage')) {
        const inv = await api<{ invitations: Invitation[] }>(`/orgs/${org.id}/invitations`);
        setInvitations(inv.invitations);
      }
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [org.id, org.role]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<unknown>, success: string) => {
    setError('');
    setNotice('');
    try {
      await fn();
      setNotice(success);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  if (!members) return <Spinner />;
  const assignable = ORG_ROLES.filter((r) => r !== 'owner' && roleRank(r) <= roleRank(org.role));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Team</h1>
          <p className="muted">People who can access {org.name}.</p>
        </div>
      </div>
      <div className="stack" style={{ marginBottom: '1rem' }}>
        <Alert kind="error">{error}</Alert>
        <Alert kind="success">{notice}</Alert>
      </div>

      {canManage && writable ? (
        <form
          className="card stack"
          onSubmit={async (event) => {
            event.preventDefault();
            setInviteLink('');
            await act(async () => {
              const result = await api<{ invite_url: string }>(`/orgs/${org.id}/invitations`, {
                method: 'POST',
                body: { email: inviteEmail.trim(), role: inviteRole },
              });
              setInviteLink(result.invite_url);
              setInviteEmail('');
            }, 'Invitation created. Share the link below with them.');
          }}
        >
          <h2>Invite someone</h2>
          <div className="grid-2">
            <Field label="Email">
              <input
                type="email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                required
              />
            </Field>
            <Field label="Role">
              <select value={inviteRole} onChange={(e) => setInviteRole(e.target.value as OrgRole)}>
                {assignable.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div>
            <button className="btn">Create invitation</button>
          </div>
          {inviteLink ? (
            <div className="alert">
              <div className="small muted">
                Invitation link (valid 7 days, works only for that email):
              </div>
              <div className="row" style={{ marginTop: '0.35rem' }}>
                <span className="mono" style={{ wordBreak: 'break-all', flex: 1 }}>
                  {inviteLink}
                </span>
                <CopyButton text={inviteLink} />
              </div>
            </div>
          ) : null}
        </form>
      ) : null}

      <div className="card">
        <h2>Members</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Person</th>
                <th>Role</th>
                <th>Joined</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {members.map((m) => {
                const isSelf = m.user_id === me.user.id;
                const roleOptions = ORG_ROLES.filter(
                  (r) => canChangeMemberRole(org.role, m.role, r) || r === m.role,
                );
                const canEditRole =
                  !isSelf &&
                  writable &&
                  canChangeMemberRole(org.role, m.role, m.role === 'viewer' ? 'member' : 'viewer');
                return (
                  <tr key={m.user_id}>
                    <td>
                      <div>{m.full_name || m.email}</div>
                      {m.full_name ? <div className="small muted">{m.email}</div> : null}
                      {isSelf ? <span className="badge indigo">you</span> : null}
                    </td>
                    <td>
                      {canEditRole ? (
                        <select
                          value={m.role}
                          onChange={(e) =>
                            act(
                              () =>
                                api(`/orgs/${org.id}/members/${m.user_id}`, {
                                  method: 'PATCH',
                                  body: { role: e.target.value },
                                }),
                              'Role updated.',
                            )
                          }
                          style={{ width: 'auto' }}
                        >
                          {roleOptions.map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <Badge value={m.role} />
                      )}
                    </td>
                    <td className="small muted">{formatDate(m.joined_at)}</td>
                    <td style={{ textAlign: 'right' }}>
                      <div className="row" style={{ justifyContent: 'flex-end' }}>
                        {org.role === 'owner' && !isSelf && writable ? (
                          <button
                            className="btn secondary small"
                            onClick={() => setConfirm({ kind: 'transfer', member: m })}
                          >
                            Make owner
                          </button>
                        ) : null}
                        {writable && canRemoveMember(org.role, m.role, isSelf) ? (
                          <button
                            className="btn secondary small"
                            onClick={() =>
                              setConfirm({ kind: isSelf ? 'leave' : 'remove', member: m })
                            }
                          >
                            {isSelf ? 'Leave' : 'Remove'}
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {canManage && invitations.length > 0 ? (
        <div className="card">
          <h2>Pending invitations</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Expires</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {invitations.map((inv) => (
                  <tr key={inv.id}>
                    <td>{inv.email}</td>
                    <td>
                      <Badge value={inv.role} />
                    </td>
                    <td className="small">
                      {inv.expired ? <Badge value="expired" /> : formatDate(inv.expires_at)}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {writable ? (
                        <button
                          className="btn secondary small"
                          onClick={() =>
                            act(
                              () =>
                                api(`/orgs/${org.id}/invitations/${inv.id}`, { method: 'DELETE' }),
                              'Invitation cancelled.',
                            )
                          }
                        >
                          Cancel
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {confirm ? (
        <ConfirmDialog
          title={
            confirm.kind === 'transfer'
              ? 'Transfer ownership?'
              : confirm.kind === 'leave'
                ? `Leave ${org.name}?`
                : 'Remove member?'
          }
          message={
            confirm.kind === 'transfer'
              ? `${confirm.member.email} will become the owner. You will become an admin.`
              : confirm.kind === 'leave'
                ? 'You will lose access to this organization.'
                : `${confirm.member.email} will lose access to ${org.name}.`
          }
          confirmLabel={
            confirm.kind === 'transfer'
              ? 'Transfer ownership'
              : confirm.kind === 'leave'
                ? 'Leave'
                : 'Remove'
          }
          danger={confirm.kind !== 'transfer'}
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            if (confirm.kind === 'transfer') {
              await api(`/orgs/${org.id}/transfer-ownership`, {
                method: 'POST',
                body: { user_id: confirm.member.user_id },
              });
              await refresh();
            } else {
              await api(`/orgs/${org.id}/members/${confirm.member.user_id}`, { method: 'DELETE' });
              if (confirm.kind === 'leave') {
                window.location.href = '/app';
                return;
              }
            }
            await load();
          }}
        />
      ) : null}
    </>
  );
}
