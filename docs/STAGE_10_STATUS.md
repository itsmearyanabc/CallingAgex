# Stage 10 — Payment gateway (Razorpay): status

**Date:** 22 Nov 2026 · Plan: [ROADMAP_STEPS.md](ROADMAP_STEPS.md) §Stage 10 and [SYSTEM_ARCHITECTURE_V2.md](SYSTEM_ARCHITECTURE_V2.md) §6.3 · Live database: migration `0010_payments` applied. ARMEDIAS tables are unchanged (public 6, interns_portal 8). Calling Agex now has 55 tables. Everything runs on **callingagex.armedias.com only**; nothing on armedias.com changes.

**Status: built and tested against a fake Razorpay; switched OFF until you add Razorpay keys.** Until then customers keep paying by bank transfer or UPI exactly as before.

## How a payment works
1. Customer clicks **Pay online** on a plan (Billing page). Our server creates the order with the amount **from the plan in our database** (₹5,000 + ₹900 GST = ₹5,900 for 1,000 minutes). The browser can't change the price; extra fields are rejected.
2. Razorpay Checkout opens (UPI, cards, netbanking, wallets).
3. Minutes are added only after **our server confirms the payment with Razorpay itself**, through whichever arrives first:
   - the Checkout callback: signature checked, then the payment is fetched from Razorpay's API;
   - the **signed webhook** (`payment.captured` / `order.paid` / `payment.authorized`), stored before processing and de-duplicated;
   - the **reconciliation job** every 30 min, which also expires checkouts abandoned for 3 days.

   Authorized-but-not-captured payments are captured automatically.
4. **Exactly once**: all three paths use one locked, idempotent function. The payment becomes a confirmed purchase with the usual **GST receipt** (CGST+SGST or IGST, sequential number), minutes are credited, and the customer is notified.
5. **Safety**: a wrong amount or currency, or a confirmation problem, is never credited automatically. The payment goes to **Needs review** with a critical staff alert ("received but not credited").

**Before paying**, the customer must have their state set (it decides GST on the receipt), and ARMEDIAS's company state must be set in platform settings.

## Admin
**Admin → Online payments** (Money section, with a badge for payments needing review):
- **Re-check** asks Razorpay again for a checkout ("I paid but nothing happened").
- **Refund** (finance / super admin, with a reason, audited) gives a full refund of a payment whose minutes are unused. It removes the minutes and refunds through Razorpay. Partly used purchases: adjust minutes and refund in the Razorpay dashboard. Issue a GST credit note with your CA.

## Tests
273 automated tests pass (DB 62, API 114, shared 53, worker 36, providers 8). New ones cover:
- price from the database;
- callback + duplicate webhooks credit exactly once;
- webhook-only crediting;
- forged signatures rejected;
- wrong amount held for review;
- authorized payments captured;
- refunds;
- reconciliation of lost payments;
- wallet invariants after every flow.

## To switch it on (your actions)
1. **Razorpay account + business KYC** for ARMEDIAS (GSTIN, bank account, website = callingagex.armedias.com, with the Terms / Privacy / Refund pages, which Razorpay checks).
2. Test first: put **test keys** (`rzp_test_…`) on staging:
   - API env: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`
   - Worker env: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`
3. In the Razorpay dashboard → Webhooks, add `https://callingagex.armedias.com/api/webhooks/razorpay` (staging: the staging host) with the webhook secret. Enable `payment.captured`, `payment.authorized`, `payment.failed`, `order.paid`.
4. Do a ₹1-plan test payment end to end on staging, then switch to **live keys** in production.
5. Cloudflare: don't challenge `/api/webhooks/*` (machine traffic, signature-verified).
6. Then update the website copy ("online card payments coming soon" on Pricing and Features). I'll do this when you confirm it's live.
