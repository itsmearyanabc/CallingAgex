/**
 * Internal provider error codes. These never reach customers verbatim: the API maps them to
 * generic messages (e.g. "Calling is temporarily unavailable"), keeping the provider hidden.
 */
export type ProviderErrorCode =
  | 'not_configured' // no API key on this server
  | 'auth_failed' // 401: key revoked or rotated
  | 'pool_empty' // 402 no_minutes: our prepaid pool at the provider is empty
  | 'not_found' // 404
  | 'rejected' // other 4xx (e.g. agent not live, invalid number)
  | 'rate_limited' // 429
  | 'unavailable'; // 5xx, timeouts, network errors

export class ProviderError extends Error {
  override name = 'ProviderError';
  constructor(
    readonly code: ProviderErrorCode,
    message: string,
    readonly status: number | null = null,
    readonly providerCode: string | null = null,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
  }

  /** Worth retrying later (not a permanent rejection). */
  get transient(): boolean {
    return this.code === 'unavailable' || this.code === 'rate_limited';
  }
}

export function isProviderError(error: unknown): error is ProviderError {
  return error instanceof ProviderError;
}
