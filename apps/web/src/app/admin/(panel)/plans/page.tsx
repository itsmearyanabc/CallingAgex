'use client';

import { formatINR, formatMinutes, quote } from '@agex/shared/money';
import { useCallback, useEffect, useState } from 'react';
import { useStaff } from '@/components/admin-context';
import { Alert, Badge, Field, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Plan {
  id: string;
  code: string;
  name: string;
  description: string | null;
  minutes: number;
  rate_paise: number;
  gst_rate_bp: number;
  total_paise: number;
  visibility: 'public' | 'hidden' | 'reseller';
  is_active: boolean;
  sort_order: number;
  badge: string | null;
  times_sold: number;
  features: { max_agents?: number; max_concurrent_campaigns?: number; api_access?: boolean };
}

interface Draft {
  code: string;
  name: string;
  description: string;
  minutes: string;
  rate: string;
  visibility: Plan['visibility'];
  is_active: boolean;
  sort_order: string;
  badge: string;
  max_agents: string;
  max_campaigns: string;
  api_access: boolean;
}

const EMPTY: Draft = {
  code: '',
  name: '',
  description: '',
  minutes: '1000',
  rate: '5',
  visibility: 'public',
  is_active: true,
  sort_order: '0',
  badge: '',
  max_agents: '',
  max_campaigns: '',
  api_access: false,
};

function toDraft(p: Plan): Draft {
  return {
    code: p.code,
    name: p.name,
    description: p.description ?? '',
    minutes: String(p.minutes),
    rate: String(p.rate_paise / 100),
    visibility: p.visibility,
    is_active: p.is_active,
    sort_order: String(p.sort_order),
    badge: p.badge ?? '',
    max_agents: p.features.max_agents?.toString() ?? '',
    max_campaigns: p.features.max_concurrent_campaigns?.toString() ?? '',
    api_access: Boolean(p.features.api_access),
  };
}

export default function AdminPlansPage() {
  const staff = useStaff();
  const editable = staff.can('plans.manage');
  const [plans, setPlans] = useState<Plan[]>();
  const [editing, setEditing] = useState<Plan | 'new' | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      setPlans((await api<{ plans: Plan[] }>('/admin/plans')).plans);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const minutes = Number(draft.minutes);
  const ratePaise = Math.round(Number(draft.rate) * 100);
  const preview =
    Number.isInteger(minutes) && minutes > 0 && ratePaise > 0 ? quote(minutes, ratePaise) : null;

  const save = async () => {
    setError('');
    setNotice('');
    const features: Record<string, unknown> = { api_access: draft.api_access };
    if (draft.max_agents) features.max_agents = Number(draft.max_agents);
    if (draft.max_campaigns) features.max_concurrent_campaigns = Number(draft.max_campaigns);
    const body = {
      code: draft.code.trim(),
      name: draft.name.trim(),
      description: draft.description.trim() || null,
      minutes,
      rate_paise: ratePaise,
      visibility: draft.visibility,
      is_active: draft.is_active,
      sort_order: Number(draft.sort_order) || 0,
      badge: draft.badge.trim() || null,
      features,
    };
    try {
      if (editing === 'new') await api('/admin/plans', { method: 'POST', body });
      else if (editing) await api(`/admin/plans/${editing.id}`, { method: 'PATCH', body });
      setNotice('Plan saved.');
      setEditing(null);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Plans</h1>
          <p className="muted">Minute packs customers can buy. Prices are before 18% GST.</p>
        </div>
        {editable && !editing ? (
          <button
            className="btn"
            onClick={() => {
              setDraft(EMPTY);
              setEditing('new');
            }}
          >
            New plan
          </button>
        ) : null}
      </div>
      <div className="stack" style={{ marginBottom: '1rem' }}>
        <Alert kind="error">{error}</Alert>
        <Alert kind="success">{notice}</Alert>
      </div>

      {editing ? (
        <form
          className="card stack"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <h2>{editing === 'new' ? 'New plan' : `Edit ${editing.name}`}</h2>
          <div className="grid-2">
            <Field label="Name">
              <input
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                required
              />
            </Field>
            <Field label="Code" hint="Lowercase, e.g. growth-1000">
              <input
                value={draft.code}
                onChange={(e) => setDraft({ ...draft, code: e.target.value.toLowerCase() })}
                required
              />
            </Field>
            <Field label="Minutes">
              <input
                type="number"
                min={1}
                value={draft.minutes}
                onChange={(e) => setDraft({ ...draft, minutes: e.target.value })}
                required
              />
            </Field>
            <Field label="Price per minute (₹, before GST)">
              <input
                type="number"
                min={0.01}
                step="0.01"
                value={draft.rate}
                onChange={(e) => setDraft({ ...draft, rate: e.target.value })}
                required
              />
            </Field>
            <Field label="Visibility">
              <select
                value={draft.visibility}
                onChange={(e) =>
                  setDraft({ ...draft, visibility: e.target.value as Plan['visibility'] })
                }
              >
                <option value="public">Public (shown to customers)</option>
                <option value="hidden">Hidden (staff can sell it)</option>
                <option value="reseller">Resellers (later)</option>
              </select>
            </Field>
            <Field label="Badge" hint="Optional, e.g. Most popular">
              <input
                value={draft.badge}
                onChange={(e) => setDraft({ ...draft, badge: e.target.value })}
                maxLength={30}
              />
            </Field>
            <Field label="Max AI agents" hint="Leave empty for no limit">
              <input
                type="number"
                min={0}
                value={draft.max_agents}
                onChange={(e) => setDraft({ ...draft, max_agents: e.target.value })}
              />
            </Field>
            <Field label="Max campaigns at once" hint="Leave empty for no limit">
              <input
                type="number"
                min={0}
                value={draft.max_campaigns}
                onChange={(e) => setDraft({ ...draft, max_campaigns: e.target.value })}
              />
            </Field>
            <Field label="Display order">
              <input
                type="number"
                min={0}
                value={draft.sort_order}
                onChange={(e) => setDraft({ ...draft, sort_order: e.target.value })}
              />
            </Field>
          </div>
          <Field label="Description">
            <textarea
              rows={2}
              value={draft.description}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              maxLength={500}
            />
          </Field>
          <label className="check">
            <input
              type="checkbox"
              checked={draft.api_access}
              onChange={(e) => setDraft({ ...draft, api_access: e.target.checked })}
            />
            <span>Includes API access</span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={draft.is_active}
              onChange={(e) => setDraft({ ...draft, is_active: e.target.checked })}
            />
            <span>Active (can be bought)</span>
          </label>
          {preview ? (
            <Alert>
              Customer pays <strong>{formatINR(preview.total_paise)}</strong> ={' '}
              {formatMinutes(preview.minutes)} min × {formatINR(preview.rate_paise)} (
              {formatINR(preview.subtotal_paise)}) + 18% GST ({formatINR(preview.gst_paise)})
            </Alert>
          ) : null}
          <div className="row">
            <button className="btn">Save plan</button>
            <button type="button" className="btn secondary" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      <div className="card">
        {!plans ? (
          <Spinner />
        ) : plans.length === 0 ? (
          <div className="empty">No plans yet. Create the first one.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Plan</th>
                  <th>Minutes</th>
                  <th>Per minute</th>
                  <th>Customer pays</th>
                  <th>Status</th>
                  <th>Sold</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {plans.map((p) => (
                  <tr key={p.id}>
                    <td>
                      {p.name} {p.badge ? <span className="badge indigo">{p.badge}</span> : null}
                      <div className="small muted mono">{p.code}</div>
                    </td>
                    <td>{formatMinutes(p.minutes)}</td>
                    <td>{formatINR(p.rate_paise)}</td>
                    <td>{formatINR(p.total_paise)}</td>
                    <td>
                      {p.is_active ? <Badge value={p.visibility} /> : <Badge value="inactive" />}
                    </td>
                    <td>{p.times_sold}</td>
                    <td style={{ textAlign: 'right' }}>
                      {editable ? (
                        <button
                          className="btn secondary small"
                          onClick={() => {
                            setDraft(toDraft(p));
                            setEditing(p);
                          }}
                        >
                          Edit
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
