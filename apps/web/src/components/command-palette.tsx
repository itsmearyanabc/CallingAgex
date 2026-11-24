'use client';

import { formatINR } from '@agex/shared/money';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '@/lib/api';

interface Results {
  orgs: { id: string; name: string; status: string }[];
  users: { id: string; email: string; full_name: string | null }[];
  purchases: {
    id: string;
    receipt_number: string | null;
    status: string;
    total_paise: string;
    org_name: string;
    org_id: string;
  }[];
  calls: { id: string; to_number: string; status: string; org_name: string; org_id: string }[];
  campaigns: { id: string; name: string; status: string; org_name: string; org_id: string }[];
}

interface Hit {
  group: string;
  label: string;
  detail: string;
  href: string;
}

function flatten(r: Results): Hit[] {
  return [
    ...r.orgs.map((o) => ({
      group: 'Organizations',
      label: o.name,
      detail: o.status,
      href: `/admin/orgs/${o.id}`,
    })),
    ...r.users.map((u) => ({
      group: 'Users',
      label: u.email,
      detail: u.full_name ?? '',
      href: `/admin/users/${u.id}`,
    })),
    ...r.purchases.map((p) => ({
      group: 'Purchases',
      label: p.receipt_number ?? 'Pending purchase',
      detail: `${p.org_name} · ${formatINR(p.total_paise)} · ${p.status}`,
      href: `/admin/orgs/${p.org_id}`,
    })),
    ...r.calls.map((c) => ({
      group: 'Calls',
      label: c.to_number,
      detail: `${c.org_name} · ${c.status.replace('_', ' ')}`,
      href: `/admin/orgs/${c.org_id}`,
    })),
    ...r.campaigns.map((k) => ({
      group: 'Campaigns',
      label: k.name,
      detail: `${k.org_name} · ${k.status}`,
      href: `/admin/orgs/${k.org_id}`,
    })),
  ];
}

/** ⌘K / Ctrl+K: jump to any organization, user, receipt, call or campaign. */
export function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [active, setActive] = useState(0);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((v) => !v);
      }
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (open) setTimeout(() => input.current?.focus(), 0);
    else {
      setQ('');
      setHits([]);
      setError('');
    }
  }, [open]);

  useEffect(() => {
    if (q.trim().length < 2) {
      setHits([]);
      return;
    }
    const t = setTimeout(() => {
      api<Results>(`/admin/search?q=${encodeURIComponent(q.trim())}`)
        .then((r) => {
          setHits(flatten(r));
          setActive(0);
          setError('');
        })
        .catch((err) => setError(errorMessage(err)));
    }, 200);
    return () => clearTimeout(t);
  }, [q]);

  const go = (hit: Hit | undefined) => {
    if (!hit) return;
    setOpen(false);
    router.push(hit.href);
  };

  return (
    <>
      <button
        type="button"
        className="btn secondary small palette-trigger"
        onClick={() => setOpen(true)}
        aria-label="Search (Ctrl+K)"
      >
        Search orgs, users, receipts, calls… <kbd>⌘K</kbd>
      </button>
      {open ? (
        <div className="backdrop" onClick={() => setOpen(false)}>
          <div
            className="dialog palette"
            role="dialog"
            aria-label="Search"
            onClick={(e) => e.stopPropagation()}
          >
            <input
              ref={input}
              value={q}
              placeholder="Org name, email, receipt no., phone number or ID"
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setActive((a) => Math.min(hits.length - 1, a + 1));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActive((a) => Math.max(0, a - 1));
                } else if (e.key === 'Enter') {
                  go(hits[active]);
                }
              }}
            />
            {error ? <div className="small delta-down">{error}</div> : null}
            <div className="palette-results">
              {q.trim().length >= 2 && hits.length === 0 && !error ? (
                <div className="muted small" style={{ padding: '0.75rem' }}>
                  No matches.
                </div>
              ) : null}
              {hits.map((hit, i) => (
                <div key={`${hit.group}-${hit.href}-${i}`}>
                  {i === 0 || hits[i - 1]!.group !== hit.group ? (
                    <div className="palette-group">{hit.group}</div>
                  ) : null}
                  <button
                    type="button"
                    className={`palette-item ${i === active ? 'active' : ''}`}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => go(hit)}
                  >
                    <span>{hit.label}</span>
                    <span className="muted small">{hit.detail}</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
