import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Minimal Razorpay client (Orders + Payments + Refunds APIs) and signature helpers.
 * Docs: https://razorpay.com/docs/api/ — amounts are in paise, currency INR.
 */

export interface RazorpayOrder {
  id: string;
  amount: number;
  currency: string;
  receipt: string | null;
  status: 'created' | 'attempted' | 'paid';
}

export interface RazorpayPayment {
  id: string;
  order_id: string | null;
  amount: number;
  currency: string;
  status: 'created' | 'authorized' | 'captured' | 'refunded' | 'failed';
  method?: string;
  error_description?: string | null;
  amount_refunded?: number;
}

export interface RazorpayRefund {
  id: string;
  payment_id: string;
  amount: number;
  status: 'pending' | 'processed' | 'failed';
}

export class RazorpayError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'RazorpayError';
  }
}

export interface RazorpayClient {
  keyId: string;
  createOrder(input: {
    amount: number;
    receipt: string;
    notes?: Record<string, string>;
  }): Promise<RazorpayOrder>;
  fetchPayment(paymentId: string): Promise<RazorpayPayment>;
  orderPayments(orderId: string): Promise<RazorpayPayment[]>;
  capturePayment(paymentId: string, amount: number): Promise<RazorpayPayment>;
  refundPayment(
    paymentId: string,
    input: { amount?: number; notes?: Record<string, string> },
  ): Promise<RazorpayRefund>;
}

export function createRazorpay(options: {
  keyId: string;
  keySecret: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}): RazorpayClient {
  const base = (options.baseUrl ?? 'https://api.razorpay.com').replace(/\/$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  const auth = `Basic ${Buffer.from(`${options.keyId}:${options.keySecret}`).toString('base64')}`;

  async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const res = await fetchImpl(`${base}/v1${path}`, {
      method,
      headers: {
        authorization: auth,
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      error?: { description?: string };
    } & T;
    if (!res.ok) {
      throw new RazorpayError(res.status, data.error?.description ?? `Razorpay HTTP ${res.status}`);
    }
    return data;
  }

  return {
    keyId: options.keyId,
    createOrder: (input) =>
      call<RazorpayOrder>('POST', '/orders', {
        amount: input.amount,
        currency: 'INR',
        receipt: input.receipt.slice(0, 40),
        notes: input.notes ?? {},
      }),
    fetchPayment: (id) => call<RazorpayPayment>('GET', `/payments/${encodeURIComponent(id)}`),
    orderPayments: async (orderId) =>
      (
        await call<{ items: RazorpayPayment[] }>(
          'GET',
          `/orders/${encodeURIComponent(orderId)}/payments`,
        )
      ).items,
    capturePayment: (id, amount) =>
      call<RazorpayPayment>('POST', `/payments/${encodeURIComponent(id)}/capture`, {
        amount,
        currency: 'INR',
      }),
    refundPayment: (id, input) =>
      call<RazorpayRefund>('POST', `/payments/${encodeURIComponent(id)}/refund`, input),
  };
}

function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Checkout success callback: HMAC-SHA256(order_id + "|" + payment_id, key_secret). */
export function verifyPaymentSignature(
  orderId: string,
  paymentId: string,
  signature: string,
  keySecret: string,
): boolean {
  const expected = createHmac('sha256', keySecret).update(`${orderId}|${paymentId}`).digest('hex');
  return safeEqualHex(expected, signature);
}

/** Webhooks: X-Razorpay-Signature = HMAC-SHA256(raw body, webhook secret). */
export function verifyWebhookSignature(
  rawBody: string,
  signature: string,
  webhookSecret: string,
): boolean {
  const expected = createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
  return safeEqualHex(expected, signature);
}
