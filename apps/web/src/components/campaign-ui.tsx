'use client';

export const BLOCKED_REASON: Record<string, string> = {
  outside_window: 'Waiting for the calling window to open.',
  insufficient_minutes: 'Paused: not enough minutes. Buy minutes and it continues automatically.',
  agent_not_live: 'Paused: the agent is not live.',
  agent_busy: 'Waiting: the agent is finishing another batch.',
  platform_paused: 'Calling is temporarily paused by our support team. It resumes automatically.',
  org_suspended: 'Your organization is suspended.',
};

export const CAMPAIGN_STATUS_COLOR: Record<string, string> = {
  draft: '',
  scheduled: 'indigo',
  running: 'green',
  paused: 'amber',
  completed: 'green',
  stopped: 'red',
  failed: 'red',
};

export interface Progress {
  counts: Record<string, number>;
  total: number;
  done: number;
  minutes_used: number;
  calls: number;
  answered: number;
}

export function ProgressBar({ progress }: { progress: Progress }) {
  const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
  return (
    <div>
      <div
        style={{ background: 'var(--surface-2)', borderRadius: 999, height: 8, overflow: 'hidden' }}
      >
        <div style={{ width: `${pct}%`, background: 'var(--accent)', height: '100%' }} />
      </div>
      <div className="small muted" style={{ marginTop: 4 }}>
        {progress.done} of {progress.total} done · {progress.answered} answered ·{' '}
        {progress.minutes_used} min used
      </div>
    </div>
  );
}

export const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
