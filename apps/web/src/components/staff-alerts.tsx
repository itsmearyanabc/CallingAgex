'use client';

import type { ReactNode } from 'react';

export interface StaffAlert {
  id: string;
  key?: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  body: string | null;
  first_seen: string;
  last_seen?: string;
  resolved_at?: string | null;
  acknowledged_at: string | null;
  acknowledged_by_email?: string | null;
}

const SEVERITY_LABEL = { critical: 'Critical', warning: 'Warning', info: 'Info' } as const;

/** One alert: severity is shown in words as well as the coloured edge (never colour alone). */
export function AlertRow({ alert, actions }: { alert: StaffAlert; actions?: ReactNode }) {
  return (
    <div className={`alert-row ${alert.severity}`}>
      <strong className="small" style={{ minWidth: '4.5rem' }}>
        {SEVERITY_LABEL[alert.severity]}
      </strong>
      <div style={{ flex: 1 }}>
        <div>{alert.title}</div>
        {alert.body ? (
          <div className="small muted" style={{ whiteSpace: 'pre-wrap' }}>
            {alert.body}
          </div>
        ) : null}
      </div>
      {actions}
    </div>
  );
}
