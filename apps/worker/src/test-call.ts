import { withService, type Sql } from '@agex/db';
import { PlivoError } from '@agex/providers';
import { placeVoiceCall, type DialerConfig } from './dialer';
import { finalizeVoiceCall, type FinalizeOptions } from './finalize';
import type { JobLogger } from './jobs';

/** A test call is cut after this long (the minutes reserved for it). */
export const TEST_CALL_SECONDS = 180;

/**
 * Places a customer's test call ("call me"). The API already checked the rules and reserved the
 * minutes; if the call can't be placed, it is closed and the minutes go back at once.
 */
export async function placeTestCall(
  sql: Sql,
  cfg: Pick<DialerConfig, 'plivo' | 'fromNumber' | 'publicBaseUrl'> | null,
  voiceCallId: string,
  log: JobLogger,
  options: FinalizeOptions = {},
): Promise<'placed' | 'failed' | 'skipped'> {
  const [v] = await sql<{ to_number: string; status: string }[]>`
    select to_number, status from callingagex.voice_calls where id = ${voiceCallId} and purpose = 'test'`;
  if (!v || v.status !== 'queued') return 'skipped'; // already handled (job retried)
  let cause: string;
  if (!cfg) {
    cause = 'engine_not_configured';
  } else {
    try {
      // No voicemail detection: the customer is calling their own phone and expects it to ring.
      await placeVoiceCall(sql, cfg, voiceCallId, v.to_number, TEST_CALL_SECONDS, false);
      return 'placed';
    } catch (err) {
      cause = `dial_error_${err instanceof PlivoError ? err.status : 'network'}`;
      log.error({ err, voiceCallId }, 'could not place a test call');
    }
  }
  await withService(
    sql,
    (
      tx,
    ) => tx`update callingagex.voice_calls set status = 'failed', ended_at = now(), hangup_cause = ${cause}
               where id = ${voiceCallId} and ended_at is null`,
  );
  await finalizeVoiceCall(sql, null, voiceCallId, log, options); // nothing billed; minutes released
  return 'failed';
}
