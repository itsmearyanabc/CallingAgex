'use client';

import { useState } from 'react';
import { api, errorMessage } from '@/lib/api';

interface Checkout {
  key: string;
  order_id: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  prefill: { email?: string; name?: string };
  notes: Record<string, string>;
}

interface RazorpayResponse {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
  }
}

const SCRIPT = 'https://checkout.razorpay.com/v1/checkout.js';

function loadCheckout(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = SCRIPT;
    el.onload = () => resolve();
    el.onerror = () =>
      reject(new Error('Could not load the payment window. Check your connection.'));
    document.body.appendChild(el);
  });
}

type Result =
  | { status: 'paid'; receipt_number: string | null }
  | { status: 'processing' | 'review'; message?: string };

/**
 * "Pay online" through Razorpay Checkout (UPI, cards, netbanking, wallets). Minutes are added by
 * our server after it confirms the payment with Razorpay, never by this page.
 */
export function PayOnlineButton({
  orgId,
  planId,
  onDone,
  onError,
}: {
  orgId: string;
  planId: string;
  onDone: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);

  const pollStatus = async (paymentOrderId: string) => {
    for (let i = 0; i < 10; i += 1) {
      await new Promise((r) => setTimeout(r, 3000));
      const { order } = await api<{ order: { status: string; receipt_number: string | null } }>(
        `/orgs/${orgId}/payments/orders/${paymentOrderId}`,
      );
      if (order.status === 'paid')
        return onDone(`Payment received. Minutes added (receipt ${order.receipt_number}).`);
      if (order.status === 'review')
        return onDone('Payment received. Our team will add your minutes shortly.');
    }
    onDone('Payment is being confirmed. Your minutes appear here as soon as it completes.');
  };

  const start = async () => {
    setBusy(true);
    try {
      const [{ payment_order_id, checkout }] = await Promise.all([
        api<{ payment_order_id: string; checkout: Checkout }>(`/orgs/${orgId}/payments/orders`, {
          method: 'POST',
          body: { plan_id: planId },
        }),
        loadCheckout(),
      ]);
      const rzp = new window.Razorpay!({
        ...checkout,
        theme: { color: '#4f46e5' },
        modal: { ondismiss: () => setBusy(false) },
        handler: async (response: RazorpayResponse) => {
          try {
            const result = await api<Result>(`/orgs/${orgId}/payments/verify`, {
              method: 'POST',
              body: response,
            });
            if (result.status === 'paid') {
              onDone(`Payment received. Minutes added (receipt ${result.receipt_number}).`);
            } else if (result.status === 'review') {
              onDone(result.message ?? 'Payment received. Our team will add your minutes shortly.');
            } else {
              await pollStatus(payment_order_id);
            }
          } catch (err) {
            onError(
              `${errorMessage(err)} If money was taken, it will be credited automatically or refunded.`,
            );
          } finally {
            setBusy(false);
          }
        },
      });
      rzp.open();
    } catch (err) {
      onError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <button className="btn" disabled={busy} onClick={() => void start()}>
      {busy ? 'Opening…' : 'Pay online'}
    </button>
  );
}
