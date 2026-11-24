'use client';

import { useApp } from '@/components/app-context';
import { AuditTable } from '@/components/audit-table';

export default function AuditPage() {
  const { org } = useApp();
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Audit log</h1>
          <p className="muted">Every change made in {org.name}, newest first.</p>
        </div>
      </div>
      <div className="card">
        <AuditTable basePath={`/orgs/${org.id}/audit-logs`} />
      </div>
    </>
  );
}
