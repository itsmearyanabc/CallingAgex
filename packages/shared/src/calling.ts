/**
 * Calling rules shared by the API (launch checks, UI) and the worker (dispatch engine).
 */

export const CAMPAIGN_PURPOSES = ['service', 'transactional', 'promotional'] as const;
export type CampaignPurpose = (typeof CAMPAIGN_PURPOSES)[number];

/** Versioned text the customer must accept at launch (stored with the campaign). */
export const COMPLIANCE_TEXT_VERSION = '2026-11-v2';
export const COMPLIANCE_TEXT =
  'I confirm that every person in this campaign has consented to be contacted by my business for this purpose, ' +
  'that the purpose selected is accurate, and that anyone who asks not to be called again will be removed. ' +
  'I understand the service may pause or stop campaigns that receive complaints.';

/** Best outcome first: a recipient's final status is the best of its calls. */
export const CALL_STATUS_RANK: Record<string, number> = {
  answered: 4,
  busy: 3,
  no_answer: 2,
  failed: 1,
};

export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

function istParts(date: Date): { minutes: number; dow: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(date);
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  const wd = parts.find((p) => p.type === 'weekday')?.value ?? 'Sun';
  return { minutes: h * 60 + m, dow: DAYS.indexOf(wd as (typeof DAYS)[number]) };
}

export function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

export interface CallingWindow {
  start: string; // HH:MM, India time
  end: string;
  days: number[]; // 0 = Sunday
}

/**
 * Whether a call batch may start now: inside the window, on an allowed day, and not within
 * `marginMinutes` of the window closing (so a batch doesn't run past it).
 */
export function windowState(
  window: CallingWindow,
  now = new Date(),
  marginMinutes = 0,
): { open: boolean; closingSoon: boolean } {
  const { minutes, dow } = istParts(now);
  const start = hhmmToMinutes(window.start);
  const end = hhmmToMinutes(window.end);
  const open = window.days.includes(dow) && minutes >= start && minutes < end;
  return { open, closingSoon: open && minutes >= end - marginMinutes };
}

/** Intersection of a campaign window with the platform's hard limits. */
export function effectiveWindow(
  campaign: CallingWindow,
  platform: { start: string; end: string },
): CallingWindow {
  const start =
    hhmmToMinutes(campaign.start) > hhmmToMinutes(platform.start) ? campaign.start : platform.start;
  const end =
    hhmmToMinutes(campaign.end) < hhmmToMinutes(platform.end) ? campaign.end : platform.end;
  return { start, end, days: campaign.days };
}
