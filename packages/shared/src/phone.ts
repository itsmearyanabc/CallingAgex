/**
 * Phone numbers are stored and sent to the voice provider in E.164 (e.g. +919876543210).
 * At launch only Indian numbers are allowed. 10-digit numbers get +91 server-side,
 * as the provider's guidance requires.
 */

export const E164 = /^\+[1-9]\d{6,14}$/;

export type PhoneResult =
  { ok: true; e164: string } | { ok: false; reason: 'empty' | 'invalid' | 'country_not_allowed' };

export function normalizeIndianPhone(input: string): PhoneResult {
  const raw = (input ?? '').trim();
  if (!raw) return { ok: false, reason: 'empty' };
  const hasPlus = raw.startsWith('+');
  const digits = raw.replace(/[^\d]/g, '');

  let national: string | null = null;
  if (hasPlus) {
    if (!digits.startsWith('91')) return { ok: false, reason: 'country_not_allowed' };
    national = digits.slice(2);
  } else if (digits.length === 10) {
    national = digits;
  } else if (digits.length === 11 && digits.startsWith('0')) {
    national = digits.slice(1);
  } else if (digits.length === 12 && digits.startsWith('91')) {
    national = digits.slice(2);
  } else {
    return { ok: false, reason: 'invalid' };
  }
  // Indian numbers: 10 digits, not starting with 0 or 1.
  if (!/^[2-9]\d{9}$/.test(national)) return { ok: false, reason: 'invalid' };
  return { ok: true, e164: `+91${national}` };
}
