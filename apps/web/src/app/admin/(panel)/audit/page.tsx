'use client';

import { useState } from 'react';
import { AuditTable } from '@/components/audit-table';

export default function AdminAuditPage() {
  const [action, setAction] = useState('');
  const [applied, setApplied] = useState('');
  const path = `/admin/audit-logs${applied ? `?action=${encodeURIComponent(applied)}` : ''}`;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Audit log</h1>
          <p className="muted">Every staff and customer action across the platform.</p>
        </div>
      </div>
      <div className="card stack">
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            setApplied(action.trim());
          }}
        >
          <input
            placeholder="Filter by action prefix, e.g. admin. or org.member"
            value={action}
            onChange={(e) => setAction(e.target.value)}
            style={{ flex: 1, minWidth: 220 }}
          />
          <button className="btn secondary">Filter</button>
        </form>
        <AuditTable key={path} basePath={path} showOrg />
      </div>
    </>
  );
}
