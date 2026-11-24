import { createHash, randomBytes } from 'node:crypto';

/** Customer API keys look like `cak_live_<32 random chars>`; only the SHA-256 hash is stored. */
export function generateApiKey(env: 'live' | 'test' = 'live') {
  const random = randomBytes(24).toString('base64url'); // 32 characters
  const key = `cak_${env}_${random}`;
  return { key, prefix: key.slice(0, 16), hash: hashApiKey(key) };
}

export function hashApiKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export function looksLikeApiKey(value: string): boolean {
  return /^cak_(live|test)_[A-Za-z0-9_-]{32}$/.test(value);
}

/** Webhook signing secret, shown to the customer once. */
export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString('base64url')}`;
}
