'use client';

import { useCallback, useEffect, useState } from 'react';
import { ConfirmDialog } from '@/components/ui';
import { api } from '@/lib/api';

/** Staff switch for an organization's public API access (a plan with API access also grants it). */
export function OrgApiAccess({
  orgId,
  canEdit,
  onChanged,
}: {
  orgId: string;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const [state, setState] = useState<{ api_access: boolean; manual_api_access: boolean }>();
  const [open, setOpen] = useState(false);
  const load = useCallback(async () => {
    setState(await api(`/admin/orgs/${orgId}/entitlements`));
  }, [orgId]);
  useEffect(() => {
    void load().catch(() => undefined);
  }, [load]);
  if (!state) return <>…</>;
  const viaPlan = state.api_access && !state.manual_api_access;
  return (
    <>
      {state.api_access ? (viaPlan ? 'Enabled (by plan)' : 'Enabled') : 'Not enabled'}{' '}
      {canEdit ? (
        <button className="btn ghost small" onClick={() => setOpen(true)}>
          {state.manual_api_access ? 'Disable' : 'Enable'}
        </button>
      ) : null}
      {open ? (
        <ConfirmDialog
          title={state.manual_api_access ? 'Disable API access?' : 'Enable API access?'}
          message={
            state.manual_api_access
              ? 'Their API keys stop working (unless a purchased plan includes API access). Webhooks keep working.'
              : 'Admins of this organization can create API keys and run campaigns from their own systems.'
          }
          confirmLabel={state.manual_api_access ? 'Disable' : 'Enable'}
          requireReason
          onClose={() => setOpen(false)}
          onConfirm={async (reason) => {
            await api(`/admin/orgs/${orgId}/entitlements`, {
              method: 'PUT',
              body: { api_access: !state.manual_api_access, reason },
            });
            await load();
            onChanged();
          }}
        />
      ) : null}
    </>
  );
}
