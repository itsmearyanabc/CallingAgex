'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Lead {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  company: string | null;
  use_case: string | null;
  monthly_minutes: string | null;
  message: string | null;
  source_page: string | null;
  language: string | null;
  status: string;
  staff_notes: string | null;
  created_at: string;
  updated_at: string;
  assignee_email: string | null;
}

const STATUSES = ['new', 'contacted', 'qualified', 'won', 'lost', 'spam'] as const;
const USE_CASE: Record<string, string> = {
  lead_qualification: 'Lead qualification',
  reminders: 'Reminders',
  feedback: 'Feedback & surveys',
  support: 'Support follow-ups',
  other: 'Other',
};
const VOLUME: Record<string, string> = {
  under_1000: '< 1,000 min/month',
  '1000_10000': '1k–10k min/month',
  '10000_50000': '10k–50k min/month',
  over_50000: '> 50k min/month',
};

function LeadCard({ lead, onChanged }: { lead: Lead; onChanged: () => void }) {
  const [notes, setNotes] = useState(lead.staff_notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const update = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError('');
    try {
      await api(`/admin/leads/${lead.id}`, { method: 'PATCH', body });
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card stack">
      <div className="row between" style={{ alignItems: 'flex-start' }}>
        <div>
          <strong>{lead.name}</strong>
          {lead.company ? <span className="muted"> · {lead.company}</span> : null}
          <div className="small">
            <a href={`mailto:${lead.email}`}>{lead.email}</a>
            {lead.phone ? (
              <>
                {' · '}
                <a href={`tel:${lead.phone.replace(/[^+0-9]/g, '')}`}>{lead.phone}</a>
              </>
            ) : null}
          </div>
          <div className="small muted">
            {formatDate(lead.created_at)}
            {lead.source_page ? ` · from ${lead.source_page}` : ''}
            {lead.language === 'hi' ? ' · Hindi page' : ''}
          </div>
        </div>
        <div className="row" style={{ gap: '0.3rem', flexWrap: 'wrap' }}>
          <span className="badge">{lead.status}</span>
          {lead.use_case ? <span className="badge indigo">{USE_CASE[lead.use_case]}</span> : null}
          {lead.monthly_minutes ? (
            <span className="badge">{VOLUME[lead.monthly_minutes]}</span>
          ) : null}
        </div>
      </div>
      {lead.message ? <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{lead.message}</p> : null}
      <label className="field">
        <span>Notes{lead.assignee_email ? ` · owner ${lead.assignee_email}` : ''}</span>
        <textarea
          rows={2}
          value={notes}
          maxLength={5000}
          onChange={(e) => setNotes(e.target.value)}
        />
      </label>
      <Alert kind="error">{error}</Alert>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        {notes !== (lead.staff_notes ?? '') ? (
          <button
            className="btn small"
            disabled={busy}
            onClick={() => void update({ staff_notes: notes || null })}
          >
            Save notes
          </button>
        ) : null}
        {!lead.assignee_email ? (
          <button
            className="btn secondary small"
            disabled={busy}
            onClick={() => void update({ assign_to_me: true })}
          >
            I&apos;ll handle it
          </button>
        ) : null}
        <select
          value={lead.status}
          disabled={busy}
          onChange={(e) => void update({ status: e.target.value, staff_notes: notes || null })}
          aria-label="Lead status"
        >
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

export default function AdminLeadsPage() {
  const [filter, setFilter] = useState<string>('');
  const [leads, setLeads] = useState<Lead[]>();
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setLeads(
        (await api<{ leads: Lead[] }>(`/admin/leads${filter ? `?status=${filter}` : ''}`)).leads,
      );
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [filter]);
  useEffect(() => {
    setLeads(undefined);
    void load();
  }, [load]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Sales leads</h1>
          <p className="muted">Enquiries from the website contact forms (English and Hindi).</p>
        </div>
      </div>
      <div className="row" style={{ gap: '0.35rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
        {[['', 'Open'], ...STATUSES.map((s) => [s, s])].map(([value, label]) => (
          <button
            key={value || 'open'}
            className={`btn small ${filter === value ? '' : 'secondary'}`}
            onClick={() => setFilter(value!)}
          >
            {label}
          </button>
        ))}
      </div>
      <Alert kind="error">{error}</Alert>
      {!leads ? <Spinner /> : null}
      {leads?.length === 0 ? <div className="card muted">No leads here.</div> : null}
      <div className="stack">
        {leads?.map((l) => (
          <LeadCard key={`${l.id}-${l.updated_at}`} lead={l} onChanged={() => void load()} />
        ))}
      </div>
    </>
  );
}
