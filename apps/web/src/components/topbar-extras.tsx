'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { Brand } from '@/components/brand';
import { Alert, Field, formatDate } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Notice {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  severity: 'info' | 'success' | 'warning' | 'critical';
  created_at: string;
  read: boolean;
}

const SEVERITY_ICON: Record<Notice['severity'], string> = {
  info: 'ℹ︎',
  success: '✓',
  warning: '!',
  critical: '‼',
};

/** Bell with unread count; refreshes every minute and when opened. */
export function NotificationBell({ orgId }: { orgId: string }) {
  const [items, setItems] = useState<Notice[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const data = await api<{ items: Notice[]; unread: number }>(`/notifications?org_id=${orgId}`);
      setItems(data.items);
      setUnread(data.unread);
    } catch {
      /* the bell is best-effort */
    }
  }, [orgId]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const markAllRead = async () => {
    const ids = items.filter((i) => !i.read).map((i) => i.id);
    if (!ids.length) return;
    setItems((prev) => prev.map((i) => ({ ...i, read: true })));
    setUnread(0);
    await api('/notifications/read', { method: 'POST', body: { ids } }).catch(() => undefined);
  };

  const markRead = (n: Notice) => {
    if (n.read) return;
    setItems((prev) => prev.map((i) => (i.id === n.id ? { ...i, read: true } : i)));
    setUnread((u) => Math.max(0, u - 1));
    void api('/notifications/read', { method: 'POST', body: { ids: [n.id] } }).catch(
      () => undefined,
    );
  };

  return (
    <div className="bell" ref={ref}>
      <button
        type="button"
        className="btn ghost small"
        aria-label={`Notifications${unread ? ` (${unread} unread)` : ''}`}
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          if (!open) void load();
        }}
      >
        🔔
        {unread ? <span className="dot">{unread > 9 ? '9+' : unread}</span> : null}
      </button>
      {open ? (
        <div className="dropdown" role="dialog" aria-label="Notifications">
          <div
            className="row between"
            style={{ padding: '0.6rem 0.85rem', borderBottom: '1px solid var(--border)' }}
          >
            <strong>Notifications</strong>
            {unread ? (
              <button type="button" className="btn ghost small" onClick={() => void markAllRead()}>
                Mark all read
              </button>
            ) : null}
          </div>
          {items.length === 0 ? (
            <div className="muted small" style={{ padding: '1rem 0.85rem' }}>
              You&apos;re all caught up.
            </div>
          ) : (
            items.map((n) => {
              const content = (
                <>
                  <div className="row" style={{ gap: '0.4rem', alignItems: 'baseline' }}>
                    <span aria-hidden="true">{SEVERITY_ICON[n.severity]}</span>
                    <strong className="small">{n.title}</strong>
                  </div>
                  {n.body ? <div className="small muted">{n.body}</div> : null}
                  <div className="small muted">{formatDate(n.created_at)}</div>
                </>
              );
              const cls = `item ${n.read ? '' : 'unread'}`;
              return n.link ? (
                <Link
                  key={n.id}
                  href={n.link}
                  className={cls}
                  onClick={() => {
                    markRead(n);
                    setOpen(false);
                  }}
                >
                  {content}
                </Link>
              ) : (
                <div key={n.id} className={cls} onClick={() => markRead(n)}>
                  {content}
                </div>
              );
            })
          )}
        </div>
      ) : null}
    </div>
  );
}

interface SupportRow {
  id: string;
  subject: string;
  status: string;
  created_at: string;
}

/** "Help" button opening a drawer with a contact form and the user's past requests. */
export function HelpButton({ orgId, brand }: { orgId: string; brand?: Brand | null }) {
  const [open, setOpen] = useState(false);
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const [history, setHistory] = useState<SupportRow[]>([]);

  useEffect(() => {
    if (!open || brand) return;
    api<{ requests: SupportRow[] }>('/support-requests')
      .then((d) => setHistory(d.requests))
      .catch(() => undefined);
  }, [open, sent, brand]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/support-requests', {
        method: 'POST',
        body: {
          org_id: orgId,
          subject,
          message,
          page_url: window.location.pathname.slice(0, 300),
        },
      });
      setSent(true);
      setSubject('');
      setMessage('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  // Reseller clients get help from their reseller, not from us.
  if (brand) {
    return (
      <>
        <button type="button" className="btn ghost small" onClick={() => setOpen(true)}>
          Help
        </button>
        {open ? (
          <div className="backdrop" onClick={() => setOpen(false)}>
            <div
              className="dialog stack"
              role="dialog"
              aria-label="Help"
              onClick={(e) => e.stopPropagation()}
            >
              <h2>Need help?</h2>
              <p className="muted" style={{ margin: 0 }}>
                Contact {brand.name}:
              </p>
              <ul style={{ margin: 0 }}>
                {brand.support_email ? (
                  <li>
                    <a href={`mailto:${brand.support_email}`}>{brand.support_email}</a>
                  </li>
                ) : null}
                {brand.support_phone ? (
                  <li>
                    <a href={`tel:${brand.support_phone.replace(/[^+0-9]/g, '')}`}>
                      {brand.support_phone}
                    </a>
                  </li>
                ) : null}
                {brand.website ? (
                  <li>
                    <a href={brand.website} target="_blank" rel="noopener noreferrer">
                      {brand.website}
                    </a>
                  </li>
                ) : null}
                {!brand.support_email && !brand.support_phone && !brand.website ? (
                  <li>Ask the person who set up your account.</li>
                ) : null}
              </ul>
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button className="btn secondary" onClick={() => setOpen(false)}>
                  Close
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </>
    );
  }

  return (
    <>
      <button type="button" className="btn ghost small" onClick={() => setOpen(true)}>
        Help
      </button>
      {open ? (
        <div className="backdrop" onClick={() => setOpen(false)}>
          <div
            className="dialog stack"
            role="dialog"
            aria-label="Help and support"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="row between">
              <h2>Help &amp; support</h2>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => setOpen(false)}
                aria-label="Close"
              >
                ✕
              </button>
            </div>
            {sent ? (
              <Alert kind="success">
                Thanks, we&apos;ve got your message and will reply by email, usually within one
                working day.
              </Alert>
            ) : null}
            <form className="stack" onSubmit={submit}>
              <Field label="Subject">
                <input
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  minLength={3}
                  maxLength={150}
                  required
                />
              </Field>
              <Field label="How can we help?">
                <textarea
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  rows={5}
                  minLength={5}
                  maxLength={5000}
                  required
                />
              </Field>
              <Alert kind="error">{error}</Alert>
              <div className="row">
                <button className="btn" disabled={busy}>
                  {busy ? 'Sending…' : 'Send message'}
                </button>
              </div>
            </form>
            {history.length ? (
              <div className="stack" style={{ gap: '0.3rem' }}>
                <strong className="small">Your recent requests</strong>
                {history.map((h) => (
                  <div key={h.id} className="row between small">
                    <span>{h.subject}</span>
                    <span className="muted">
                      {h.status} · {formatDate(h.created_at)}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}
