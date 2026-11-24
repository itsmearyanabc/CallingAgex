'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert, formatDate } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Note {
  id: string;
  body: string;
  created_at: string;
  author_email: string | null;
}

/** Staff-only notes and tags for an organization (never shown to the customer). */
export function OrgNotes({
  orgId,
  canEdit,
  onChanged,
}: {
  orgId: string;
  canEdit: boolean;
  onChanged?: () => void;
}) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const d = await api<{ notes: Note[]; tags: string[] }>(`/admin/orgs/${orgId}/notes`);
      setNotes(d.notes);
      setTags(d.tags);
      setTagInput(d.tags.join(', '));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [orgId]);
  useEffect(() => {
    void load();
  }, [load]);

  const addNote = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(`/admin/orgs/${orgId}/notes`, { method: 'POST', body: { body: draft } });
      setDraft('');
      await load();
      onChanged?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const saveTags = async () => {
    setBusy(true);
    setError('');
    try {
      const next = tagInput
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      const d = await api<{ tags: string[] }>(`/admin/orgs/${orgId}/tags`, {
        method: 'PUT',
        body: { tags: next },
      });
      setTags(d.tags);
      setTagInput(d.tags.join(', '));
      onChanged?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card stack">
      <div className="row between">
        <h2>Staff notes</h2>
        <div className="row" style={{ gap: '0.3rem', flexWrap: 'wrap' }}>
          {tags.map((t) => (
            <span key={t} className="badge indigo">
              {t}
            </span>
          ))}
        </div>
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        Internal only: the customer never sees notes or tags.
      </p>
      <Alert kind="error">{error}</Alert>
      {canEdit ? (
        <>
          <div className="row" style={{ gap: '0.5rem' }}>
            <input
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              placeholder="Tags, comma separated (e.g. pilot, vip)"
              style={{ flex: 1 }}
            />
            <button
              className="btn secondary small"
              disabled={busy || tagInput === tags.join(', ')}
              onClick={() => void saveTags()}
            >
              Save tags
            </button>
          </div>
          <form className="stack" onSubmit={addNote}>
            <textarea
              rows={2}
              value={draft}
              maxLength={5000}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Add a note: calls, promises, context for the next person"
            />
            <div className="row">
              <button className="btn small" disabled={busy || !draft.trim()}>
                Add note
              </button>
            </div>
          </form>
        </>
      ) : null}
      {notes.length === 0 ? <p className="muted small">No notes yet.</p> : null}
      {notes.map((n) => (
        <div key={n.id} style={{ borderTop: '1px solid var(--border)', paddingTop: '0.5rem' }}>
          <div style={{ whiteSpace: 'pre-wrap' }}>{n.body}</div>
          <div className="small muted">
            {n.author_email ?? 'staff'} · {formatDate(n.created_at)}
          </div>
        </div>
      ))}
    </div>
  );
}
