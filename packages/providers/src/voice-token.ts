import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Short proof that a WebSocket stream belongs to a call we placed: the API puts it in the
 * stream URL it gives Plivo, and the voice gateway checks it before accepting audio.
 */
export function voiceStreamToken(secret: string, voiceCallId: string): string {
  return createHmac('sha256', secret).update(`stream:${voiceCallId}`).digest('base64url');
}

export function verifyVoiceStreamToken(
  secret: string,
  voiceCallId: string,
  token: string,
): boolean {
  const expected = Buffer.from(voiceStreamToken(secret, voiceCallId));
  const given = Buffer.from(token ?? '');
  return expected.length === given.length && timingSafeEqual(expected, given);
}
