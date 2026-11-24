# Stage 3 — Minutes wallet & plans (manual top-up): status

**Date:** 22 Nov 2026 · Design: [DESIGN_STAGES_1-3.md](DESIGN_STAGES_1-3.md) §Stage 3 · Applied to the live database (migration `0003_billing`; ARMEDIAS tables unchanged).

## What exists

| Area | Built | Verified by |
|---|---|---|
| Plans | Admin creates and edits minute packs (name, minutes, ₹/min, visibility, badge, limits). Customers see active public plans with the GST breakdown. Public pricing endpoint for the website. | API tests |
| Wallet & ledger | Prepaid minute wallet per organization (created automatically). Minute lots (oldest used first, never expire). **Append-only** ledger. Holds (reservations) with 24 h expiry. Overrun → deficit, paid off first by the next credit. | 22 database tests, incl. 50 simultaneous reservations and 1,000 random operations with all balance checks still passing |
| Purchases (offline) | Customer requests a plan and sees the payment details. Staff record the payment (UTR/UPI ref; the same reference can't be recorded twice), then confirm it. Confirmation splits GST into CGST+SGST (same state) or IGST, issues a gapless receipt number `AGX/2026-27/00001` and adds the minutes exactly once. Void allowed only while no minutes from it have been used. Optional two-person rule. | API tests (full flow) |
| GST math | 18% rounded half-up in paise, enforced by **database constraints**: a purchase whose totals don't add up cannot be saved. | DB + shared tests |
| Receipts | One-page A4 PDF, generated from frozen snapshots, downloadable by customer managers+ and staff | PDF tests |
| Adjustments | Staff add bonus minutes or remove unused ones, with a reason and an Idempotency-Key (retries can't double-apply) | API tests |
| Admin dashboard | Revenue sold, GST collected, minutes sold/used, margin, unused-minutes value, purchase queue alert, and a balance check alert | Build + API tests |
| Worker | `holds.expire` every 10 min; `wallet.invariants` nightly at 02:30 IST (logs an error if any balance doesn't match its ledger) | Worker tests |
| Web | `/app/billing` (balance, plans, Buy → payment instructions, requests, receipts, statement). `/admin/plans`, `/admin/purchases` (requests · waiting · confirmed · void, record / confirm / void / receipt). Billing card with "Adjust minutes" on the admin organization page. | Production build. Browser: billing route + onboarding redirect. |

**Totals:** 118 automated tests pass (DB 38, API 48, shared 25, worker 7).

## Before the first real sale (your steps)
1. **Admin 2FA**: finish the authenticator setup at `/admin/login` (needed for every admin page).
2. **Admin → Settings**:
   - ARMEDIAS legal name, **GSTIN**, **state** (required to confirm purchases), address
   - UPI ID / bank details (shown to customers when they click Buy)
   - support email
3. **Admin → Plans**: create the packs you want to sell, e.g. 100 min @ ₹5 = ₹590, 1,000 min @ ₹5 = ₹5,900.
4. ⚖️ Ask your CA whether the receipt must be a full **GST tax invoice** (HSN/SAC code, invoice wording, e-invoicing threshold). The PDF layout is ready to switch.

## How a sale works
1. The customer opens Billing and clicks **Buy** on a plan, then sees the amount and your UPI/bank details.
2. The customer pays and shares the reference with you.
3. Go to Admin → Purchases → Requests and click **Record payment** (method, reference, date).
4. Check the money arrived in the bank, then click **Confirm**. The minutes are added and a receipt is issued, which the customer can download.

## Not included (planned)
- Automatic emails (request received, minutes added, low balance): these need the email provider (Supabase SMTP / Resend).
- Payment proof upload: staff currently record the UTR reference and a note.
- Online payment gateway: Stage 10.
