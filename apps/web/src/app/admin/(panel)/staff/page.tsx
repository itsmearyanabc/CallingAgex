'use client';

import { STAFF_ROLES, type StaffRole } from '@agex/shared/permissions';
import { useCallback, useEffect, useState } from 'react';
import { useStaff } from '@/components/admin-context';
import { Alert, Badge, Field, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface StaffRow {
  user_id: string;
  role: StaffRole;
  is_active: boolean;
  email: string | null;
  full_name: string | null;
  last_login_at: string | null;
}

const ROLE_HELP: Record<StaffRole, string> = {
  support: 'Read everything, help users (reset 2FA)',
  finance: 'Record and confirm purchases, adjust minutes',
  admin: 'Manage organizations, plans and agents',
  super_admin: 'Everything, including staff and platform settings',
};

export default function AdminStaffPage() {
  const me = useStaff();
  const [rows, setRows] = useState<StaffRow[]>();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<StaffRole>('support');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const manage = me.can('staff.manage');

  const load = useCallback(async () => {
    try {
      setRows((await api<{ staff: StaffRow[] }>('/admin/staff')).staff);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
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

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Staff</h1>
          <p className="muted">ARMEDIAS team members with admin panel access.</p>
        </div>
      </div>
      <div className="stack" style={{ marginBottom: '1rem' }}>
        <Alert kind="error">{error}</Alert>
        <Alert kind="success">{notice}</Alert>
      </div>
      {manage ? (
        <form
          className="card stack"
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              const res = await api<{ invited: boolean }>('/admin/staff', {
                method: 'POST',
                body: { email: email.trim(), role },
              });
              setEmail('');
              if (res.invited)
                setNotice(
                  'Invitation email sent. They must set up two-factor authentication on first login.',
                );
            }, 'Staff member added.');
          }}
        >
          <h2>Add staff member</h2>
          <div className="grid-2">
            <Field label="Email" hint="Use a work email, separate from any customer account">
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </Field>
            <Field label="Role" hint={ROLE_HELP[role]}>
              <select value={role} onChange={(e) => setRole(e.target.value as StaffRole)}>
                {STAFF_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {r.replace('_', ' ')}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div>
            <button className="btn">Add</button>
          </div>
        </form>
      ) : null}
      <div className="card">
        {!rows ? (
          <Spinner />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Person</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Last admin login</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => {
                  const self = s.user_id === me.user_id;
                  return (
                    <tr key={s.user_id}>
                      <td>
                        {s.email ?? s.user_id}{' '}
                        {self ? <span className="badge indigo">you</span> : null}
                      </td>
                      <td>
                        {manage && !self ? (
                          <select
                            value={s.role}
                            style={{ width: 'auto' }}
                            onChange={(e) =>
                              act(
                                () =>
                                  api(`/admin/staff/${s.user_id}`, {
                                    method: 'PATCH',
                                    body: { role: e.target.value },
                                  }),
                                'Role updated.',
                              )
                            }
                          >
                            {STAFF_ROLES.map((r) => (
                              <option key={r} value={r}>
                                {r.replace('_', ' ')}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <Badge value={s.role} />
                        )}
                      </td>
                      <td>{s.is_active ? <Badge value="active" /> : <Badge value="disabled" />}</td>
                      <td className="small muted">{formatDate(s.last_login_at)}</td>
                      <td style={{ textAlign: 'right' }}>
                        {manage && !self ? (
                          <button
                            className="btn secondary small"
                            onClick={() =>
                              act(
                                () =>
                                  api(`/admin/staff/${s.user_id}`, {
                                    method: 'PATCH',
                                    body: { is_active: !s.is_active },
                                  }),
                                s.is_active ? 'Access removed.' : 'Access restored.',
                              )
                            }
                          >
                            {s.is_active ? 'Remove access' : 'Restore access'}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
