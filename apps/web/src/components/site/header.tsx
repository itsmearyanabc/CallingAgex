'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { Logo } from '../logo';
import { ThemeToggle } from '../theme-toggle';

const LINKS = [
  { href: '/features', label: 'Features' },
  { href: '/use-cases', label: 'Use cases' },
  { href: '/pricing', label: 'Pricing' },
  { href: '/blog', label: 'Blog' },
  { href: '/contact', label: 'Contact' },
];

export function SiteHeader() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  return (
    <header className="site-header">
      <div className="site-container site-header-row">
        <Link
          href="/"
          className="site-logo"
          aria-label="Calling Agex home"
          onClick={() => setOpen(false)}
        >
          <Logo size={28} />
        </Link>
        <button
          type="button"
          className="btn ghost small site-menu-toggle"
          aria-expanded={open}
          aria-controls="site-nav"
          onClick={() => setOpen(!open)}
        >
          Menu
        </button>
        <nav id="site-nav" className={`site-nav ${open ? 'open' : ''}`} aria-label="Main">
          {LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              aria-current={pathname.startsWith(l.href) ? 'page' : undefined}
              onClick={() => setOpen(false)}
            >
              {l.label}
            </Link>
          ))}
          <Link href="/hi" lang="hi" onClick={() => setOpen(false)}>
            हिंदी
          </Link>
          <Link href="/login" className="site-nav-login" onClick={() => setOpen(false)}>
            Sign in
          </Link>
          <Link href="/signup" className="btn small" onClick={() => setOpen(false)}>
            Get started
          </Link>
          <ThemeToggle />
        </nav>
      </div>
    </header>
  );
}
