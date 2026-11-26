'use client';

import { can } from '@agex/shared/permissions';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AppContext, type Me } from '@/components/app-context';
import { needsSecondFactor, TotpChallenge } from '@/components/mfa';
import { BrandMark, useBrandTheme, useHostBranding } from '@/components/brand';
import { LegalGate } from '@/components/legal-gate';
import { HelpButton, NotificationBell } from '@/components/topbar-extras';
import { Alert, Badge, Spinner } from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';
import { supabaseBrowser } from '@/lib/supabase/client';
import { ThemeToggle } from '@/components/theme-toggle';

const ORG_KEY = 'callingagex.org';

function readStoredOrg(): string | null {
  try {
    return window.localStorage.getItem(ORG_KEY);
  } catch {
    return null;
  }
}

function Shell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [me, setMe] = useState<Me>();
  const [orgId, setOrgId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [needsMfa, setNeedsMfa] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      if (await needsSecondFactor()) {
        setNeedsMfa(true);
        return;
      }
      const data = await api<Me>('/me');
      if (data.organizations.length === 0) {
        router.replace('/onboarding');
        return;
      }
      setMe(data);
      const wanted = params.get('org') ?? readStoredOrg();
      const chosen = data.organizations.find((o) => o.id === wanted) ?? data.organizations[0]!;
      setOrgId(chosen.id);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        router.replace(`/login?next=${encodeURIComponent(pathname)}`);
        return;
      }
      setError(errorMessage(err));
    }
  }, [params, pathname, router]);

  useEffect(() => {
    void load();
  }, [load]);

  const switchOrg = useCallback((id: string) => {
    setOrgId(id);
    try {
      window.localStorage.setItem(ORG_KEY, id);
    } catch {
      /* private mode: fine */
    }
  }, []);

  useEffect(() => {
    if (orgId) switchOrg(orgId);
  }, [orgId, switchOrg]);

  const org = useMemo(() => me?.organizations.find((o) => o.id === orgId), [me, orgId]);
  useBrandTheme(org?.brand);
  const hostBrand = useHostBranding();

  if (needsMfa) {
    return (
      <div className="auth-wrap">
        <div className="auth-card stack">
          <div className="brand">
            <BrandMark brand={hostBrand} />
          </div>
          <h1>Two-factor authentication</h1>
          <TotpChallenge
            onDone={() => {
              setNeedsMfa(false);
              void load();
            }}
          />
        </div>
      </div>
    );
  }
  if (error) {
    return (
      <div className="auth-wrap">
        <div className="auth-card stack">
          <Alert kind="error">{error}</Alert>
          <button className="btn" onClick={() => void load()}>
            Try again
          </button>
        </div>
      </div>
    );
  }
  if (!me || !org) return <Spinner />;

  const nav = [
    { href: '/app', label: 'Dashboard', show: true },
    { href: '/app/analytics', label: 'Analytics', show: true },
    { href: '/app/agents', label: 'AI agents', show: true },
    { href: '/app/contacts', label: 'Contacts', show: can(org.role, 'contacts.view') },
    { href: '/app/campaigns', label: 'Campaigns', show: true },
    { href: '/app/calls', label: 'Calls', show: can(org.role, 'calls.view') },
    { href: '/app/billing', label: 'Billing & minutes', show: true },
    { href: '/app/team', label: 'Team', show: true },
    { href: '/app/settings', label: 'Settings', show: true },
    { href: '/app/developers', label: 'Developers', show: can(org.role, 'developers.manage') },
    {
      href: '/app/reseller',
      label: 'Clients & branding',
      show: org.type === 'reseller' && can(org.role, 'reseller.view'),
    },
    { href: '/app/audit', label: 'Audit log', show: can(org.role, 'audit.view') },
  ];

  return (
    <AppContext.Provider value={{ me, org, refresh: load, switchOrg }}>
      <div className="shell">
        <aside className={`sidebar ${menuOpen ? 'open' : ''}`} onClick={() => setMenuOpen(false)}>
          <div className="brand">
            <BrandMark brand={org.brand} />
          </div>
          {me.organizations.length > 1 ? (
            <select
              value={org.id}
              onChange={(e) => switchOrg(e.target.value)}
              onClick={(e) => e.stopPropagation()}
              aria-label="Switch organization"
            >
              {me.organizations.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="small muted" style={{ padding: '0 0.6rem' }}>
              {org.name}
            </div>
          )}
          <div className="section">Workspace</div>
          {nav
            .filter((item) => item.show)
            .map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className={`nav ${(item.href === '/app' ? pathname === '/app' : pathname.startsWith(item.href)) ? 'active' : ''}`}
              >
                {item.label}
              </Link>
            ))}
          <div className="spacer" />
          {me.staff ? (
            <Link href="/admin" className="nav small">
              Open admin panel →
            </Link>
          ) : null}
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
              <strong>{org.name}</strong>
              <Badge value={org.role} />
              {org.status !== 'active' ? <Badge value={org.status} /> : null}
            </div>
            <div className="row small">
              <HelpButton orgId={org.id} brand={org.brand} />
              <NotificationBell orgId={org.id} />
              <ThemeToggle />
              <span className="muted">{me.user.email}</span>
              <button
                className="btn secondary small"
                onClick={async () => {
                  await supabaseBrowser().auth.signOut();
                  router.replace('/login');
                }}
              >
                Sign out
              </button>
            </div>
          </header>
          <main className="content">
            {org.status === 'suspended' ? (
              <div style={{ marginBottom: '1rem' }}>
                <Alert kind="error">
                  This organization is suspended. You can view your data but not make changes.
                  Please contact support.
                </Alert>
              </div>
            ) : null}
            {children}
          </main>
          {org.brand ? (
            <footer className="legal-footer">
              {org.brand.support_email ? <span>Support: {org.brand.support_email}</span> : null}
              {org.brand.support_phone ? <span>{org.brand.support_phone}</span> : null}
            </footer>
          ) : (
            <footer className="legal-footer">
              <Link href="/legal/terms">Terms</Link>
              <Link href="/legal/privacy">Privacy</Link>
              <Link href="/legal/acceptable-use">Acceptable use</Link>
              <Link href="/legal/refunds">Refunds</Link>
            </footer>
          )}
          {org.brand ? null : <LegalGate pending={me.legal_pending} onDone={() => void load()} />}
        </div>
      </div>
    </AppContext.Provider>
  );
}

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<Spinner />}>
      <Shell>{children}</Shell>
    </Suspense>
  );
}
