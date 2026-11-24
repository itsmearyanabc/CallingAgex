'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface UserRow {
  id: string;
  email: string;
  created_at: string;
  last_sign_in_at: string | null;
  email_confirmed_at: string | null;
  organizations: { id: string; name: string; role: string }[];
  staff_role: string | null;
}

const PER_PAGE = 50;

export default function AdminUsersPage() {
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<UserRow[]>();
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setItems(undefined);
    try {
      const params = new URLSearchParams({ page: String(page), per_page: String(PER_PAGE) });
      if (search) params.set('q', search);
      const data = await api<{ items: UserRow[] }>(`/admin/users?${params}`);
      setItems(data.items);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [page, search]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <div className="page-head">
        <h1>Users</h1>
      </div>
      <div className="card stack">
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setSearch(q.trim());
          }}
        >
          <input
            type="email"
            placeholder="Find by exact email…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            style={{ flex: 1, minWidth: 220 }}
          />
          <button className="btn secondary">Search</button>
          {search ? (
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                setQ('');
                setSearch('');
              }}
            >
              Clear
            </button>
          ) : null}
        </form>
        <Alert kind="error">{error}</Alert>
        {!items ? (
          <Spinner />
        ) : items.length === 0 ? (
          <div className="empty">No users found.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Organizations</th>
                  <th>Signed up</th>
                  <th>Last sign-in</th>
                </tr>
              </thead>
              <tbody>
                {items.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <Link href={`/admin/users/${u.id}`}>{u.email}</Link>{' '}
                      {u.staff_role ? <Badge value={u.staff_role} /> : null}
                      {!u.email_confirmed_at ? <Badge value="pending" /> : null}
                    </td>
                    <td className="small">
                      {u.organizations.length
                        ? u.organizations.map((o) => (
                            <div key={o.id}>
                              <Link href={`/admin/orgs/${o.id}`}>{o.name}</Link>{' '}
                              <span className="muted">({o.role})</span>
                            </div>
                          ))
                        : '—'}
                    </td>
                    <td className="small muted">{formatDate(u.created_at)}</td>
                    <td className="small muted">{formatDate(u.last_sign_in_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!search ? (
          <div className="row">
            <button
              className="btn secondary"
              disabled={page === 1}
              onClick={() => setPage((p) => p - 1)}
            >
              Previous
            </button>
            <span className="muted small">Page {page}</span>
            <button
              className="btn secondary"
              disabled={!items || items.length < PER_PAGE}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </button>
          </div>
        ) : null}
      </div>
    </>
  );
}
