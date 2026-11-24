'use client';

import { useState } from 'react';
import { ConfirmDialog } from '@/components/ui';
import { api } from '@/lib/api';

/** Staff switch: make an organization a white-label reseller partner (or undo, if it has no clients). */
export function OrgResellerToggle({
  orgId,
  type,
  canEdit,
  onChanged,
}: {
  orgId: string;
  type: string;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const isReseller = type === 'reseller';
  if (type === 'reseller_client') return <>Client of a reseller</>;
  return (
    <>
      {isReseller ? 'Reseller partner' : 'Direct customer'}{' '}
      {canEdit ? (
        <button className="btn ghost small" onClick={() => setOpen(true)}>
          {isReseller ? 'Make direct' : 'Make reseller'}
        </button>
      ) : null}
      {open ? (
        <ConfirmDialog
          title={isReseller ? 'Turn back into a direct customer?' : 'Make this a reseller partner?'}
          message={
            isReseller
              ? 'Only possible when it has no clients. Wholesale plans disappear from its billing page.'
              : 'Its admins can create client accounts under their own brand, share minutes with them and buy wholesale plans. Only do this after a signed reseller agreement.'
          }
          confirmLabel={isReseller ? 'Make direct' : 'Make reseller'}
          requireReason
          onClose={() => setOpen(false)}
          onConfirm={async (reason) => {
            await api(`/admin/orgs/${orgId}/reseller`, {
              method: 'PUT',
              body: { reseller: !isReseller, reason },
            });
            onChanged();
          }}
        />
      ) : null}
    </>
  );
}
