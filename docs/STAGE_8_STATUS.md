# Stage 8 — Public website & SEO: status

**Date:** 22 Nov 2026 · Plan: [ROADMAP_STEPS.md](ROADMAP_STEPS.md) §Stage 8 and [SYSTEM_ARCHITECTURE_V2.md](SYSTEM_ARCHITECTURE_V2.md) §10 · Live database: migration `0008_sales_leads` applied. ARMEDIAS tables are unchanged (public 6, interns_portal 8). Calling Agex now has 48 tables.

## What exists

| Area | Built | Checked |
|---|---|---|
| Pages | **Home** (hero with an example call, features, how it works, use cases, FAQ), **Features**, **Pricing** (live plans from the API, refreshed every 5 min, or labelled example packs until you create plans; cost calculator; FAQ), **Use cases** + 4 detail pages (lead qualification, reminders, feedback, support follow-ups), **Contact**, **Hindi landing page `/hi`**, **Blog** with 5 articles, legal pages. Shared header (mobile menu) and footer. | Browser: desktop + 375 px mobile, no horizontal scroll |
| Content rules | Only claims the product meets today (each checked against the code): languages, agent setup by our team, test calls, CSV import limits, calling windows, 09:00–21:00 cap, frequency limit, do-not-call, consent confirmation, retention, roles, 2FA, GST receipts, billing on answered calls rounded up per minute. Not claimed: per-contact personalisation, inbound calls, CRM integrations; the API and online payment are marked "coming next". **No provider name anywhere** (scanned). | Manual review + scan |
| Contact form | English and Hindi. Stored in `sales_leads`. Protected by a rate limit (5 per 10 min per IP), a hidden honeypot field, and **Cloudflare Turnstile** when `TURNSTILE_SECRET_KEY` (API) and `NEXT_PUBLIC_TURNSTILE_SITE_KEY` (web) are set. Public pages don't load the sign-in library. | API tests |
| Admin `/admin/leads` | New / contacted / qualified / won / lost / spam, "I'll handle it", notes, sidebar count of new leads. Status changes are audited. | API tests |
| Technical SEO | Per-page title and description, **canonical URLs**, Open Graph + Twitter cards, a generated **social image**, `hreflang` (en-IN ↔ hi-IN) on home and `/hi`, **JSON-LD**: Organization, SoftwareApplication with offer, Product with offers, FAQPage (home, pricing), Article (blog). `sitemap.xml` (21 URLs), `robots.txt` blocks `/app`, `/admin`, `/api`, `/onboarding`, `/invite`, `/auth` in production and **everything** on staging/local. All public pages are statically generated. | Browser + build output |
| Search Console | `NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION` and `NEXT_PUBLIC_BING_SITE_VERIFICATION` build variables, passed through Docker and the production deploy workflow. | — |

**Totals:** 245 automated tests pass (DB 62, API 93, shared 52, worker 30, providers 8).

## Not done
- **Lighthouse scores** weren't measured (this environment can't run Lighthouse). The pages are static, system fonts, no images except the social card, and ~106 kB of JS on most pages, so scores should be high. Run Lighthouse on staging once it's deployed.
- **"Indexed in Google"** happens after launch on the production domain: add the site in Search Console (paste the verification code into the GitHub variable), submit `sitemap.xml`.
- **Analytics**: none yet, by choice. Add self-hosted Umami (free, cookie-less) later if you want visitor numbers.
- Comparison pages and more Hindi pages: add when there's real customer feedback to base them on.

## Your actions
1. Read the copy (home, pricing, use cases, 5 articles) and tell me anything you'd say differently. It's your brand voice.
2. Create the real **plans** in Admin → Plans; the pricing page picks them up automatically.
3. Turnstile: create a widget in Cloudflare, set the site key (web build variable) and secret (API env).
4. After go-live: Google Search Console + Bing Webmaster verification and sitemap submission.
