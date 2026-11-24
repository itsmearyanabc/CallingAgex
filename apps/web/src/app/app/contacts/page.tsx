'use client';

import { guessColumns, parseCsv } from '@agex/shared/csv';
import { can } from '@agex/shared/permissions';
import { useCallback, useEffect, useState } from 'react';
import { useApp } from '@/components/app-context';
import { Alert, Badge, ConfirmDialog, Field, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

type Tab = 'contacts' | 'lists' | 'import' | 'dnc';

interface Contact {
  id: string;
  phone_e164: string;
  name: string | null;
  email: string | null;
  consent_status: string;
  opted_out_at: string | null;
  last_call_status: string | null;
  last_called_at: string | null;
  call_count: number;
}
interface List {
  id: string;
  name: string;
  contact_count: number;
  created_at: string;
}
interface ImportRow {
  id: string;
  file_name: string;
  status: string;
  total_rows: number;
  imported: number;
  updated: number;
  invalid: number;
  duplicate_in_file: number;
  suppressed: number;
  error: string | null;
  report?: { row: number; value: string; reason: string }[];
  created_at: string;
}

function ContactsTab({ lists }: { lists: List[] }) {
  const { org } = useApp();
  const manage = can(org.role, 'contacts.manage') && org.status === 'active';
  const [q, setQ] = useState('');
  const [listId, setListId] = useState('');
  const [items, setItems] = useState<Contact[]>();
  const [total, setTotal] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [addList, setAddList] = useState('');
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState<Contact | null>(null);

  const load = useCallback(
    async (after?: string | null) => {
      try {
        const params = new URLSearchParams();
        if (q.trim()) params.set('q', q.trim());
        if (listId) params.set('list_id', listId);
        if (after) params.set('cursor', after);
        const d = await api<{ items: Contact[]; total: number; next_cursor: string | null }>(
          `/orgs/${org.id}/contacts?${params}`,
        );
        setItems((prev) => (after ? [...(prev ?? []), ...d.items] : d.items));
        setTotal(d.total);
        setCursor(d.next_cursor);
      } catch (err) {
        setError(errorMessage(err));
      }
    },
    [org.id, q, listId],
  );
  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <div className="stack">
      <Alert kind="error">{error}</Alert>
      {manage ? (
        <form
          className="card row"
          onSubmit={async (e) => {
            e.preventDefault();
            setError('');
            try {
              await api(`/orgs/${org.id}/contacts`, {
                method: 'POST',
                body: {
                  phone,
                  ...(name.trim() ? { name: name.trim() } : {}),
                  ...(addList ? { list_ids: [addList] } : {}),
                },
              });
              setPhone('');
              setName('');
              await load();
            } catch (err) {
              setError(errorMessage(err));
            }
          }}
        >
          <Field label="Mobile">
            <input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="98765 43210"
              required
            />
          </Field>
          <Field label="Name">
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Add to list">
            <select value={addList} onChange={(e) => setAddList(e.target.value)}>
              <option value="">—</option>
              {lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </Field>
          <button className="btn" style={{ alignSelf: 'flex-end' }}>
            Add contact
          </button>
        </form>
      ) : null}
      <div className="card stack">
        <div className="row">
          <input
            placeholder="Search name or number…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            style={{ flex: 1, minWidth: 200 }}
          />
          <select
            value={listId}
            onChange={(e) => setListId(e.target.value)}
            style={{ width: 'auto' }}
          >
            <option value="">All contacts ({total})</option>
            {lists.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name} ({l.contact_count})
              </option>
            ))}
          </select>
        </div>
        {!items ? (
          <Spinner />
        ) : items.length === 0 ? (
          <div className="empty">No contacts yet. Add one above or import a CSV.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Contact</th>
                  <th>Consent</th>
                  <th>Last call</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((c) => (
                  <tr key={c.id}>
                    <td>
                      {c.name ?? <span className="muted">No name</span>}
                      <div className="small mono">{c.phone_e164}</div>
                    </td>
                    <td>
                      {c.opted_out_at ? (
                        <Badge value="do not call" />
                      ) : (
                        <span className="small">{c.consent_status}</span>
                      )}
                    </td>
                    <td className="small">
                      {c.last_call_status
                        ? `${c.last_call_status.replace('_', ' ')} · ${formatDate(c.last_called_at)}`
                        : '—'}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <div className="row" style={{ justifyContent: 'flex-end' }}>
                        {!c.opted_out_at ? (
                          <button
                            className="btn secondary small"
                            onClick={async () => {
                              await api(`/orgs/${org.id}/contacts/${c.id}/opt-out`, {
                                method: 'POST',
                              }).catch((err) => setError(errorMessage(err)));
                              await load();
                            }}
                          >
                            Do not call
                          </button>
                        ) : null}
                        {manage ? (
                          <button className="btn ghost small" onClick={() => setDeleting(c)}>
                            Delete
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {cursor ? (
          <div>
            <button className="btn secondary" onClick={() => void load(cursor)}>
              Load more
            </button>
          </div>
        ) : null}
      </div>
      {deleting ? (
        <ConfirmDialog
          title="Delete contact?"
          message={`${deleting.phone_e164} and its personal details are removed. Past call records are kept for billing.`}
          confirmLabel="Delete"
          danger
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await api(`/orgs/${org.id}/contacts/${deleting.id}`, { method: 'DELETE' });
            await load();
          }}
        />
      ) : null}
    </div>
  );
}

function ListsTab({ lists, reload }: { lists: List[]; reload: () => Promise<void> }) {
  const { org } = useApp();
  const manage = can(org.role, 'contacts.manage') && org.status === 'active';
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  return (
    <div className="stack">
      <Alert kind="error">{error}</Alert>
      {manage ? (
        <form
          className="card row"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await api(`/orgs/${org.id}/lists`, { method: 'POST', body: { name: name.trim() } });
              setName('');
              await reload();
            } catch (err) {
              setError(errorMessage(err));
            }
          }}
        >
          <Field label="New list">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Diwali leads"
              required
            />
          </Field>
          <button className="btn" style={{ alignSelf: 'flex-end' }}>
            Create list
          </button>
        </form>
      ) : null}
      <div className="card">
        {lists.length === 0 ? (
          <div className="empty">No lists yet. Lists are how you choose who a campaign calls.</div>
        ) : (
          <table>
            <tbody>
              {lists.map((l) => (
                <tr key={l.id}>
                  <td>{l.name}</td>
                  <td>{l.contact_count} contacts</td>
                  <td className="small muted">{formatDate(l.created_at)}</td>
                  <td style={{ textAlign: 'right' }}>
                    {manage ? (
                      <button
                        className="btn ghost small"
                        onClick={async () => {
                          await api(`/orgs/${org.id}/lists/${l.id}/archive`, {
                            method: 'POST',
                          }).catch((err) => setError(errorMessage(err)));
                          await reload();
                        }}
                      >
                        Archive
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function ImportTab({ lists, reload }: { lists: List[]; reload: () => Promise<void> }) {
  const { org } = useApp();
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [preview, setPreview] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<{
    phone: number | null;
    name: number | null;
    email: number | null;
  }>({ phone: null, name: null, email: null });
  const [listChoice, setListChoice] = useState('new');
  const [newList, setNewList] = useState('');
  const [consent, setConsent] = useState<'unknown' | 'obtained'>('obtained');
  const [consentSource, setConsentSource] = useState('');
  const [current, setCurrent] = useState<ImportRow | null>(null);
  const [history, setHistory] = useState<ImportRow[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const loadHistory = useCallback(async () => {
    const d = await api<{ imports: ImportRow[] }>(`/orgs/${org.id}/imports`).catch(() => ({
      imports: [],
    }));
    setHistory(d.imports);
  }, [org.id]);
  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  // Follow the running import until it finishes.
  useEffect(() => {
    if (!current || current.status === 'completed' || current.status === 'failed') return;
    const t = setInterval(async () => {
      const d = await api<{ import: ImportRow }>(`/orgs/${org.id}/imports/${current.id}`).catch(
        () => null,
      );
      if (d) setCurrent(d.import);
      if (d && (d.import.status === 'completed' || d.import.status === 'failed')) {
        void reload();
        void loadHistory();
      }
    }, 2000);
    return () => clearInterval(t);
  }, [current, org.id, reload, loadHistory]);

  const header = preview[0] ?? [];
  return (
    <div className="stack">
      <Alert kind="error">{error}</Alert>
      <div className="card stack">
        <h2>Import contacts from a CSV file</h2>
        <p className="small muted">
          One row per person, with a header row. Excel: File → Save As → CSV. 10-digit Indian
          numbers get +91 automatically.
        </p>
        <input
          type="file"
          accept=".csv,text/csv"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            setError('');
            setCurrent(null);
            if (!f) return;
            if (f.size > 5 * 1024 * 1024) {
              setError('The file is larger than 5 MB. Split it into smaller files.');
              return;
            }
            const text = await f.text();
            const rows = parseCsv(text, 6);
            setFile({ name: f.name, text });
            setPreview(rows);
            setMapping(guessColumns(rows[0] ?? []));
            setNewList(f.name.replace(/\.csv$/i, ''));
          }}
        />
        {file ? (
          <>
            <div className="grid-2">
              {(['phone', 'name', 'email'] as const).map((key) => (
                <Field
                  key={key}
                  label={
                    key === 'phone'
                      ? 'Phone number column (required)'
                      : `${key[0]!.toUpperCase()}${key.slice(1)} column`
                  }
                >
                  <select
                    value={mapping[key] ?? ''}
                    onChange={(e) =>
                      setMapping({
                        ...mapping,
                        [key]: e.target.value === '' ? null : Number(e.target.value),
                      })
                    }
                  >
                    <option value="">—</option>
                    {header.map((h, i) => (
                      <option key={i} value={i}>
                        {h || `Column ${i + 1}`}
                      </option>
                    ))}
                  </select>
                </Field>
              ))}
              <Field label="Add to list">
                <select value={listChoice} onChange={(e) => setListChoice(e.target.value)}>
                  <option value="new">New list…</option>
                  {lists.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </Field>
              {listChoice === 'new' ? (
                <Field label="New list name">
                  <input value={newList} onChange={(e) => setNewList(e.target.value)} />
                </Field>
              ) : null}
              <Field label="Did these people agree to be called?">
                <select
                  value={consent}
                  onChange={(e) => setConsent(e.target.value as 'unknown' | 'obtained')}
                >
                  <option value="obtained">Yes, they gave consent</option>
                  <option value="unknown">Not sure</option>
                </select>
              </Field>
              {consent === 'obtained' ? (
                <Field label="How was consent collected?" hint="e.g. website enquiry form">
                  <input value={consentSource} onChange={(e) => setConsentSource(e.target.value)} />
                </Field>
              ) : null}
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    {header.map((h, i) => (
                      <th key={i}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.slice(1).map((row, r) => (
                    <tr key={r}>
                      {header.map((_, i) => (
                        <td key={i} className="small">
                          {row[i]}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <button
                className="btn"
                disabled={
                  busy || mapping.phone === null || (listChoice === 'new' && !newList.trim())
                }
                onClick={async () => {
                  setBusy(true);
                  setError('');
                  try {
                    const res = await api<{ import: { id: string } }>(`/orgs/${org.id}/imports`, {
                      method: 'POST',
                      body: {
                        file_name: file.name,
                        csv: file.text,
                        mapping: { phone: mapping.phone, name: mapping.name, email: mapping.email },
                        ...(listChoice === 'new'
                          ? { new_list_name: newList.trim() }
                          : { list_id: listChoice }),
                        consent_status: consent,
                        ...(consent === 'obtained' && consentSource.trim()
                          ? { consent_source: consentSource.trim() }
                          : {}),
                      },
                    });
                    setCurrent({ id: res.import.id, status: 'queued' } as ImportRow);
                    setFile(null);
                    setPreview([]);
                  } catch (err) {
                    setError(errorMessage(err));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Import
              </button>
            </div>
          </>
        ) : null}
        {current ? (
          current.status === 'completed' ? (
            <Alert kind="success">
              Done: {current.imported} new, {current.updated} updated, {current.invalid} invalid,{' '}
              {current.duplicate_in_file} duplicates in file
              {current.suppressed ? `, ${current.suppressed} on your do-not-call list` : ''}.
            </Alert>
          ) : current.status === 'failed' ? (
            <Alert kind="error">{current.error}</Alert>
          ) : (
            <Alert>Importing… this page updates automatically.</Alert>
          )
        ) : null}
        {current?.report?.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Row</th>
                  <th>Value</th>
                  <th>Problem</th>
                </tr>
              </thead>
              <tbody>
                {current.report.slice(0, 50).map((r) => (
                  <tr key={r.row}>
                    <td>{r.row}</td>
                    <td className="mono small">{r.value}</td>
                    <td className="small">{r.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
      {history.length ? (
        <div className="card">
          <h2>Recent imports</h2>
          <table>
            <tbody>
              {history.map((h) => (
                <tr key={h.id}>
                  <td>{h.file_name}</td>
                  <td>
                    <Badge value={h.status} />
                  </td>
                  <td className="small">
                    {h.imported} new · {h.updated} updated · {h.invalid} invalid
                  </td>
                  <td className="small muted">{formatDate(h.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

function DncTab() {
  const { org } = useApp();
  const manage = can(org.role, 'contacts.manage') && org.status === 'active';
  const [entries, setEntries] =
    useState<
      { id: string; phone_e164: string; reason: string; source: string; created_at: string }[]
    >();
  const [text, setText] = useState('');
  const [notice, setNotice] = useState('');
  const load = useCallback(async () => {
    const d = await api<{ entries: typeof entries }>(`/orgs/${org.id}/suppression`);
    setEntries(d.entries);
  }, [org.id]);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <div className="stack">
      <Alert kind="success">{notice}</Alert>
      {manage ? (
        <form
          className="card stack"
          onSubmit={async (e) => {
            e.preventDefault();
            const phones = text
              .split(/[\n,;]+/)
              .map((p) => p.trim())
              .filter(Boolean);
            const res = await api<{ added: number; invalid: number }>(
              `/orgs/${org.id}/suppression`,
              { method: 'POST', body: { phones } },
            );
            setNotice(`${res.added} added${res.invalid ? `, ${res.invalid} invalid` : ''}.`);
            setText('');
            await load();
          }}
        >
          <h2>Do-not-call list</h2>
          <p className="small muted">These numbers are never called by any of your campaigns.</p>
          <Field label="Numbers" hint="One per line, or comma-separated">
            <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
          <div>
            <button className="btn">Add</button>
          </div>
        </form>
      ) : null}
      <div className="card">
        {!entries ? (
          <Spinner />
        ) : entries.length === 0 ? (
          <div className="empty">Nobody on the list.</div>
        ) : (
          <table>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td className="mono">{e.phone_e164}</td>
                  <td className="small">{e.reason.replace('_', ' ')}</td>
                  <td className="small muted">{formatDate(e.created_at)}</td>
                  <td style={{ textAlign: 'right' }}>
                    {manage ? (
                      <button
                        className="btn ghost small"
                        onClick={async () => {
                          await api(`/orgs/${org.id}/suppression/${e.id}`, { method: 'DELETE' });
                          await load();
                        }}
                      >
                        Remove
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export default function ContactsPage() {
  const { org } = useApp();
  const [tab, setTab] = useState<Tab>('contacts');
  const [lists, setLists] = useState<List[]>([]);
  const reload = useCallback(async () => {
    const d = await api<{ lists: List[] }>(`/orgs/${org.id}/lists`).catch(() => ({ lists: [] }));
    setLists(d.lists);
  }, [org.id]);
  useEffect(() => {
    void reload();
  }, [reload]);
  const tabs: [Tab, string, boolean][] = [
    ['contacts', 'Contacts', true],
    ['lists', 'Lists', true],
    ['import', 'Import CSV', can(org.role, 'contacts.manage')],
    ['dnc', 'Do-not-call', true],
  ];
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Contacts</h1>
          <p className="muted">Only call people who agreed to hear from you.</p>
        </div>
      </div>
      <div className="tabs">
        {tabs
          .filter(([, , show]) => show)
          .map(([id, label]) => (
            <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
      </div>
      {tab === 'contacts' ? <ContactsTab lists={lists} /> : null}
      {tab === 'lists' ? <ListsTab lists={lists} reload={reload} /> : null}
      {tab === 'import' ? <ImportTab lists={lists} reload={reload} /> : null}
      {tab === 'dnc' ? <DncTab /> : null}
    </>
  );
}
