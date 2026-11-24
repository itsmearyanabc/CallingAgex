/**
 * Fake Razorpay API for tests and local demos: orders, payments (paid via `pay()`),
 * capture and refunds, with Basic-auth checking. Never used in production.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RazorpayOrder, RazorpayPayment, RazorpayRefund } from './razorpay';

const rid = (prefix: string) =>
  `${prefix}_${randomBytes(7).toString('base64url').replace(/[-_]/g, 'x')}`;

export interface FakeRazorpay {
  url: string;
  keyId: string;
  keySecret: string;
  orders: Map<string, RazorpayOrder & { notes: Record<string, string> }>;
  payments: Map<string, RazorpayPayment>;
  refunds: RazorpayRefund[];
  /** Simulates the customer paying an order in Checkout. Returns the Checkout callback fields. */
  pay(
    orderId: string,
    options?: { status?: RazorpayPayment['status']; amount?: number },
  ): {
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
    payment: RazorpayPayment;
  };
  close(): Promise<void>;
}

export async function startFakeRazorpay(): Promise<FakeRazorpay> {
  const keyId = 'rzp_test_fake';
  const keySecret = 'fake_secret_' + randomBytes(6).toString('hex');
  const orders = new Map<string, RazorpayOrder & { notes: Record<string, string> }>();
  const payments = new Map<string, RazorpayPayment>();
  const refunds: RazorpayRefund[] = [];
  const expectedAuth = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;

  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const send = (status: number, body: unknown) => {
        res.statusCode = status;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(body));
      };
      if (req.headers.authorization !== expectedAuth) {
        return send(401, { error: { description: 'Authentication failed' } });
      }
      const body = raw ? JSON.parse(raw) : {};
      const path = (req.url ?? '').replace(/^\/v1/, '');
      let m: RegExpMatchArray | null;
      if (req.method === 'POST' && path === '/orders') {
        const order = {
          id: rid('order'),
          amount: body.amount,
          currency: body.currency,
          receipt: body.receipt,
          status: 'created' as const,
          notes: body.notes ?? {},
        };
        orders.set(order.id, order);
        return send(200, order);
      }
      if (req.method === 'GET' && (m = path.match(/^\/orders\/([^/]+)\/payments$/))) {
        return send(200, { items: [...payments.values()].filter((p) => p.order_id === m![1]) });
      }
      if (req.method === 'GET' && (m = path.match(/^\/payments\/([^/]+)$/))) {
        const p = payments.get(m[1]!);
        return p
          ? send(200, p)
          : send(400, { error: { description: 'The id provided does not exist' } });
      }
      if (req.method === 'POST' && (m = path.match(/^\/payments\/([^/]+)\/capture$/))) {
        const p = payments.get(m[1]!);
        if (!p || p.status !== 'authorized' || body.amount !== p.amount) {
          return send(400, { error: { description: 'Payment cannot be captured' } });
        }
        p.status = 'captured';
        return send(200, p);
      }
      if (req.method === 'POST' && (m = path.match(/^\/payments\/([^/]+)\/refund$/))) {
        const p = payments.get(m[1]!);
        if (!p || p.status !== 'captured')
          return send(400, { error: { description: 'Payment cannot be refunded' } });
        const refund: RazorpayRefund = {
          id: rid('rfnd'),
          payment_id: p.id,
          amount: body.amount ?? p.amount,
          status: 'processed',
        };
        refunds.push(refund);
        p.amount_refunded = (p.amount_refunded ?? 0) + refund.amount;
        if (p.amount_refunded >= p.amount) p.status = 'refunded';
        return send(200, refund);
      }
      return send(404, { error: { description: 'Not found' } });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url,
    keyId,
    keySecret,
    orders,
    payments,
    refunds,
    pay(orderId, options = {}) {
      const order = orders.get(orderId);
      if (!order) throw new Error('unknown order');
      const payment: RazorpayPayment = {
        id: rid('pay'),
        order_id: orderId,
        amount: options.amount ?? order.amount,
        currency: 'INR',
        status: options.status ?? 'captured',
        method: 'upi',
      };
      payments.set(payment.id, payment);
      if (payment.status === 'captured') order.status = 'paid';
      const signature = createHmac('sha256', keySecret)
        .update(`${orderId}|${payment.id}`)
        .digest('hex');
      return {
        razorpay_order_id: orderId,
        razorpay_payment_id: payment.id,
        razorpay_signature: signature,
        payment,
      };
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
