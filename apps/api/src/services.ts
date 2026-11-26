import type { Sql } from '@agex/db';
import type { RazorpayClient } from '@agex/providers';
import type { VerifyToken } from './auth/verify';
import type { AuthAdmin } from './lib/auth-admin';

/** Queues background work for the worker (the only process that talks to the voice provider). */
export interface JobQueue {
  send(
    name: string,
    data: Record<string, unknown>,
    options?: { startAfterSeconds?: number; singletonKey?: string },
  ): Promise<void>;
}

/** Everything the identity routes need; injected so tests can use a throwaway DB and fake Auth. */
export interface Services {
  sql: Sql;
  verifyToken: VerifyToken;
  authAdmin: AuthAdmin;
  jobs: JobQueue;
  /** Public base URL of the web app, used to build invitation links. */
  appUrl: string;
  /**
   * Bot check for public forms (Cloudflare Turnstile). Absent = not configured, forms rely on
   * rate limits and the honeypot only.
   */
  verifyCaptcha?: (token: string | undefined, ip: string) => Promise<boolean>;
  /** Allow http:// and private webhook URLs (local development and tests only). */
  allowInsecureWebhooks?: boolean;
  /** Online payments. Absent = not configured: customers pay offline as before. */
  razorpay?: { client: RazorpayClient; keySecret: string; webhookSecret: string };
  /** Hostname resellers point their custom domain at (CNAME), e.g. customers.callingagex.armedias.com. */
  customDomainTarget?: string;
  /** Plivo telephony for our own voice engine. Absent = not configured. */
  telephony?: {
    plivoAuthToken: string;
    /** Public origin Plivo calls back, e.g. https://callingagex.armedias.com (signatures cover it). */
    publicBaseUrl: string;
    /** WebSocket URL of the voice gateway, e.g. wss://callingagex.armedias.com/voice/stream */
    voiceStreamUrl: string;
    /** Shared with the voice gateway to sign stream URLs. */
    streamSecret: string;
  };
}
