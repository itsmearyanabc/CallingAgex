# Stage 11 — White-label resellers: status

**Date:** 24 Nov 2026 · Plan: [ROADMAP_STEPS.md](ROADMAP_STEPS.md) §Stage 11 and [SYSTEM_ARCHITECTURE_V2.md](SYSTEM_ARCHITECTURE_V2.md) §4–5 · Live database: migration `0011_resellers` applied. ARMEDIAS tables are unchanged (public 6, interns_portal 8). Calling Agex now has 56 tables. Nothing on armedias.com changes.

## How it works
- **Becoming a reseller:** staff switch an organization to *reseller partner* on its admin page, with a reason (audited), after a signed partner agreement. It then sees **wholesale plans** (plans with visibility `reseller`) on its billing page, and a new **Clients & branding** page.
- **Branding (11.1):** name, logo (https URL or an uploaded file under 80 KB), main colour, support email, phone and website. A reseller's clients see **only that brand**:
  - sidebar, page title and accent colour;
  - Help shows the reseller's contact details (support tickets don't come to us);
  - the footer shows the reseller's support contact;
  - billing says minutes come from the reseller, with no ₹5 price and no "buy" buttons;
  - our legal-acceptance pop-up isn't shown (clients are covered by the reseller's agreement with them).

  Customer-facing messages that named Calling Agex now say "our support team". The consent statement no longer names us (its version is now `2026-11-v2`).
- **Clients and minutes (11.2):** the reseller creates a client with an optional opening balance and gets an invitation link; **the first person to accept becomes the client's owner**. It can give minutes, take unused minutes back, re-send invitation links, and pause or restore a client (pausing stops their campaigns). Transfers run in the database as one locked, idempotent operation: oldest lots first, **each lot's per-minute price carried across**, so our revenue is still recognised at the price the reseller paid when the client uses the minutes. A client in deficit has it paid off by the next transfer. All three wallet checks hold in both directions (tested). Clients **cannot buy from us directly** (API-enforced). The reseller sees each client's balance and 30-day usage, but **cannot open the client's data** (calls, contacts) unless invited.
- **Custom domains (11.3):** the reseller requests e.g. `app.voicedesk.in` and adds a CNAME. Our staff activate it in Admin → Resellers once Cloudflare and nginx are set up (steps below). On an active partner domain:
  - sign-in, MFA and invitation pages carry the reseller's brand;
  - **our marketing pages redirect to the branded sign-in**;
  - `/admin` and our sitemap return 404, and `robots.txt` blocks search engines;
  - invitation links use the partner domain.
- **Branded API docs (11.4):** `https://<partner-domain>/docs`, or `/partner-docs?p=<partner id>` on our domain, linked from clients' Developers page. Same reference, with the reseller's name and logo and brand-neutral webhook headers (`Webhook-Signature`, `Webhook-Event`, `Webhook-Delivery`), now sent alongside ours.

**Totals:** 291 automated tests pass (DB 68, API 124, shared 55, worker 36, providers 8). Checked in the browser and with curl: armedias-subdomain routing is unchanged; partner-host routing redirects, hides admin and blocks robots.

## Activating a reseller domain (staff, per domain)
Everything is added to the subdomain setup only. **Do not change zone-wide settings** of armedias.com.
1. **One-time:** in Cloudflare, enable **SSL for SaaS / Custom Hostnames** on the armedias.com zone, and create a fallback origin record `customers.callingagex.armedias.com` (proxied, pointing at the VPS like `callingagex`). Set `CUSTOM_DOMAIN_TARGET=customers.callingagex.armedias.com` in the API env, so resellers see the right CNAME. Custom hostnames are billed per hostname after the free allowance; check the Cloudflare plan. *Alternative that keeps everything off the armedias.com zone: buy a dedicated Calling Agex domain and use its own zone.*
2. Add the reseller's hostname under **Custom Hostnames** and wait for it to show *Active* (the reseller's CNAME must exist).
3. On the VPS, add `server_name app.partner.com;` to `/etc/nginx/snippets/callingagex-partner-domains.conf`, then run `nginx -t && systemctl reload nginx`. Only that hostname is matched; armedias.com's server block is untouched.
4. In Supabase → Auth → URL configuration, add `https://app.partner.com/**` to the redirect URLs (for password reset and invitations).
5. Admin → Resellers → **Mark active**.

## Not included / limits
- **Emails** from Supabase Auth (verification, password reset) use the project's single template. Keep its wording brand-neutral, or add per-partner email with the email provider later.
- A reseller **charges its clients outside the platform** (phase 1, per design). Collecting money on a reseller's behalf (Razorpay Route) is a later phase.
- The reseller can't see inside a client's account. If needed, the client can invite the reseller's staff as members.
- Domain activation is manual (Cloudflare API automation can come later).
