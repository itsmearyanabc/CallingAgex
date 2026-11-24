'use client';

import { USE_CASE_LABELS } from '@agex/shared/agents';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Alert, Badge, formatDate, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface Task {
  id: string;
  kind: 'new_agent' | 'update';
  status: string;
  due_at: string;
  closed_at: string | null;
  overdue: boolean;
  agent_name: string;
  org_name: string;
  org_id: string;
  version_no: number;
  language: string;
  use_case: string;
  assignee_email: string | null;
}

const STATUS_LABEL: Record<string, string> = {
  open: 'New',
  in_progress: 'In progress',
  waiting_customer: 'Waiting for customer',
  done: 'Done',
  cancelled: 'Cancelled',
};

export default function AgentSetupQueuePage() {
  const [closed, setClosed] = useState(false);
  const [tasks, setTasks] = useState<Task[]>();
  const [error, setError] = useState('');

  useEffect(() => {
    setTasks(undefined);
    api<{ tasks: Task[] }>(`/admin/agent-setup${closed ? '?status=closed' : ''}`)
      .then((d) => setTasks(d.tasks))
      .catch((err) => setError(errorMessage(err)));
  }, [closed]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Agent setup</h1>
          <p className="muted">
            Customers build agents in their panel; recreate them in the voice studio and link them
            here.
          </p>
        </div>
      </div>
      <Alert kind="error">{error}</Alert>
      <div className="card">
        <div className="tabs">
          <button className={!closed ? 'active' : ''} onClick={() => setClosed(false)}>
            To do
          </button>
          <button className={closed ? 'active' : ''} onClick={() => setClosed(true)}>
            Closed
          </button>
        </div>
        {!tasks ? (
          <Spinner />
        ) : tasks.length === 0 ? (
          <div className="empty">
            {closed ? 'Nothing closed yet.' : 'No agents waiting for setup. 🎉'}
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>Organization</th>
                  <th>Type</th>
                  <th>Status</th>
                  <th>{closed ? 'Closed' : 'Due'}</th>
                </tr>
              </thead>
              <tbody>
                {tasks.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <Link href={`/admin/agent-setup/${t.id}`}>{t.agent_name}</Link>
                      <div className="small muted">
                        {USE_CASE_LABELS[t.use_case as keyof typeof USE_CASE_LABELS] ?? t.use_case}{' '}
                        · {t.language} · v{t.version_no}
                      </div>
                    </td>
                    <td>
                      <Link href={`/admin/orgs/${t.org_id}`}>{t.org_name}</Link>
                    </td>
                    <td>
                      {t.kind === 'update' ? <Badge value="update" /> : <Badge value="new agent" />}
                    </td>
                    <td className="small">
                      {STATUS_LABEL[t.status] ?? t.status}
                      {t.assignee_email ? <div className="muted">{t.assignee_email}</div> : null}
                    </td>
                    <td className="small">
                      {closed ? (
                        formatDate(t.closed_at)
                      ) : (
                        <span style={{ color: t.overdue ? 'var(--danger)' : undefined }}>
                          {formatDate(t.due_at)}
                          {t.overdue ? ' (overdue)' : ''}
                        </span>
                      )}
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
