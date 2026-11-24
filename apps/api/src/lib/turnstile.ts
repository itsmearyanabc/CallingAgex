/** Verifies a Cloudflare Turnstile token server-side. Fails closed on network errors. */
export function turnstileVerifier(secret: string, fetchImpl: typeof fetch = fetch) {
  return async (token: string | undefined, ip: string): Promise<boolean> => {
    if (!token) return false;
    try {
      const res = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret, response: token, remoteip: ip }),
        signal: AbortSignal.timeout(8000),
      });
      const data = (await res.json()) as { success?: boolean };
      return data.success === true;
    } catch {
      return false;
    }
  };
}
