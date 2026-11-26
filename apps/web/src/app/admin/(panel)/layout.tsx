'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { AdminContext, type StaffSession } from '@/components/admin-context';
import { CommandPalette } from '@/components/command-palette';
import { Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { supabaseBrowser } from '@/lib/supabase/client';
import { Logo } from '@/components/logo';
import { ThemeToggle } from '@/components/theme-toggle';

const IDLE_LIMIT_MS = 30 * 60_000;

type CountKey =
  | 'agent_setup'
  | 'billing_review'
  | 'purchase_requests'
  | 'pending_purchases'
  | 'support'
  | 'leads'
  | 'payments_review'
  | 'alerts';

const NAV: { section: string; items: { href: string; label: string; count?: CountKey }[] }[] = [
  {
    section: 'Overview',
    items: [
      { href: '/admin', label: 'Dashboard' },
      { href: '/admin/alerts', label: 'Alerts', count: 'alerts' },
    ],
  },
  {
    section: 'Customers',
    items: [
      { href: '/admin/orgs', label: 'Organizations' },
      { href: '/admin/users', label: 'Users' },
      { href: '/admin/support', label: 'Support inbox', count: 'support' },
      { href: '/admin/leads', label: 'Sales leads', count: 'leads' },
      { href: '/admin/resellers', label: 'Resellers' },
    ],
  },
  {
    section: 'Operations',
    items: [
      { href: '/admin/agent-setup', label: 'Agent setup', count: 'agent_setup' },
      { href: '/admin/voice-agents', label: 'Voice agents' },
      { href: '/admin/campaigns', label: 'Campaigns' },
      { href: '/admin/calls', label: 'Calls & billing review', count: 'billing_review' },
    ],
  },
  {
    section: 'Money',
    items: [
      { href: '/admin/purchases', label: 'Purchases', count: 'purchase_requests' },
      { href: '/admin/payments', label: 'Online payments', count: 'payments_review' },
      { href: '/admin/plans', label: 'Plans' },
      { href: '/admin/reports', label: 'Reports' },
    ],
  },
  {
    section: 'Platform',
    items: [
      { href: '/admin/pool', label: 'Provider & pool' },
      { href: '/admin/suppression', label: 'Do-not-call list' },
      { href: '/admin/system', label: 'System' },
    ],
  },
  {
    section: 'Admin',
    items: [
      { href: '/admin/staff', label: 'Staff' },
      { href: '/admin/audit', label: 'Audit log' },
      { href: '/admin/settings', label: 'Settings' },
    ],
  },
];

const ENV_LABEL = (process.env.NEXT_PUBLIC_APP_ENV || 'local').toUpperCase();

export default function AdminPanelLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [staff, setStaff] = useState<StaffSession>();
  const [notFound, setNotFound] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [counts, setCounts] = useState<Partial<Record<CountKey, number>>>({});

  useEffect(() => {
    (async () => {
      try {
        const session = await api<{ staff: StaffSession; mfa: { satisfied: boolean } }>(
          '/admin/session',
        );
        if (!session.mfa.satisfied) {
          router.replace('/admin/login');
          return;
        }
        setStaff(session.staff);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) router.replace('/admin/login');
        else setNotFound(true);
      }
    })();
  }, [router]);

  // Work-waiting badges, refreshed every minute and on navigation.
  useEffect(() => {
    if (!staff) return;
    const load = () =>
      api<Record<CountKey, number>>('/admin/nav-counts')
        .then(setCounts)
        .catch(() => undefined);
    void load();
    const timer = setInterval(load, 60_000);
    return () => clearInterval(timer);
  }, [staff, pathname]);

  // Sign staff out after 30 minutes without activity.
  useEffect(() => {
    if (!staff) return;
    let timer: ReturnType<typeof setTimeout>;
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        await supabaseBrowser().auth.signOut();
        router.replace('/admin/login');
      }, IDLE_LIMIT_MS);
    };
    const events = ['mousemove', 'keydown', 'click', 'scroll'] as const;
    events.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    reset();
    return () => {
      clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, reset));
    };
  }, [staff, router]);

  if (notFound) {
    return (
      <div className="center">
        <div style={{ textAlign: 'center' }}>
          <h1>404</h1>
          <p className="muted">This page could not be found.</p>
        </div>
      </div>
    );
  }
  if (!staff) return <Spinner />;

  return (
    <AdminContext.Provider value={staff}>
      <div className="shell">
        <aside className={`sidebar ${menuOpen ? 'open' : ''}`} onClick={() => setMenuOpen(false)}>
          <div className="brand row">
            <Logo size={24} /> <span className="admin-badge">ADMIN</span>
          </div>
          {NAV.map((group) => (
            <div key={group.section}>
              <div className="section">{group.section}</div>
              {group.items.map((item) => {
                const active =
                  item.href === '/admin' ? pathname === '/admin' : pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`nav ${active ? 'active' : ''}`}
                  >
                    {item.label}
                    {item.count && counts[item.count] ? (
                      <span className="nav-count">{counts[item.count]}</span>
                    ) : null}
                  </Link>
                );
              })}
            </div>
          ))}
          <div className="spacer" />
        </aside>
        <div className="main">
          <header className="topbar">
            <div className="row">
              <button
                className="btn ghost small menu-toggle"
                onClick={() => setMenuOpen(true)}
                aria-label="Open menu"
              >
                ☰
              </button>
              <span className="badge red">{ENV_LABEL}</span>
              <CommandPalette />
            </div>
            <div className="row small">
              <ThemeToggle />
              <span className="muted">
                {staff.email} · {staff.role.replace('_', ' ')}
              </span>
              <button
                className="btn secondary small"
                onClick={async () => {
                  await supabaseBrowser().auth.signOut();
                  router.replace('/admin/login');
                }}
              >
                Sign out
              </button>
            </div>
          </header>
          <main className="content">{children}</main>
        </div>
      </div>
    </AdminContext.Provider>
  );
}
