# Stage 2 — Accounts & access: status

**Date:** 22 Nov 2026 · Design: [DESIGN_STAGES_1-3.md](DESIGN_STAGES_1-3.md) §Stage 2

## Built and verified

| Area | What exists | Verified by |
|---|---|---|
| Database | Migration `0002_identity`: organizations, profiles, org_members, invitations, org_settings, platform_staff, platform_settings, audit_logs. RLS policies + `callingagex_user` RLS role. Append-only audit log. "Keep one owner" rule. | 10 RLS tests on real Postgres 17. Applied to the live ARMEDIAS project; ARMEDIAS table counts unchanged. |
| API | Supabase JWT verification (ES256, project JWKS). `/me`, onboarding, organization/settings/members, role rules, ownership transfer, invitations (link-based), audit log. Admin: session, organizations (search, suspend), users, MFA reset, staff, audit log, platform settings. | 25 integration tests (real DB, signed tokens). A real Supabase login was verified end-to-end by the local API. |
| Permissions | Shared role matrix (`@agex/shared/permissions`), used by both the API and the UI | 13 matrix tests |
| Web | Sign-up, login (+2FA), forgot/reset password, email callback, invitation page, onboarding. `/app`: dashboard, team, settings (organization, calling & privacy, security/2FA, profile), audit log. `/admin`: login with **mandatory** 2FA, dashboard, organizations, users, staff, audit log, settings. | Production build (24 routes). Manual browser check: login redirect, admin login → 2FA setup, sign-up page, invalid invite. |
| Super admin | `info@armedias.com` created (Supabase Auth) and granted `super_admin` via `pnpm --filter @agex/api seed:super-admin` | Row present in `callingagex.platform_staff` |

**Deviation from design:** queries use postgres.js tagged SQL instead of Kysely. It is simpler and already fully parameterised, and types are declared per query.

## Your next steps (manual)

### 1. Set up your admin 2FA (now)
Open `/admin/login` → sign in with the email and password you provided → scan the QR code with your authenticator app → enter the code. **Then change the password** (Settings is coming; for now use "Forgot password" on `/login`), because it was shared in chat.

### 2. Supabase Auth settings (Dashboard → ARMEDIAS project → Authentication)
ARMEDIAS doesn't use Supabase Auth, so these are safe to set for Calling Agex.

| Setting | Value |
|---|---|
| URL Configuration → Site URL | `https://callingagex.armedias.com` |
| URL Configuration → Redirect URLs | `https://callingagex.armedias.com/**`, `https://callingagex-staging.armedias.com/**`, `http://localhost:3000/**` |
| Sign In / Providers → Email | enabled; **Confirm email ON**; Secure email change ON |
| Passwords | Minimum length **10**; **Leaked password protection ON** (Pro plan feature) |
| Multi-Factor → TOTP | enabled (default) |
| Sessions → JWT expiry | **900** seconds (15 min); refresh-token rotation ON |
| Attack Protection → Captcha | Turnstile, secret key from Cloudflare (after step 3) |
| Emails → SMTP | Custom SMTP (Resend/Brevo) from `no-reply@callingagex.armedias.com`; Supabase's built-in sender is limited to a few emails per hour |
| Emails → Templates | Calling Agex wording for Confirm sign-up, Reset password, Invite user. Links use `{{ .ConfirmationURL }}`, which goes to `/auth/callback`. |

### 3. Cloudflare Turnstile
Cloudflare → Turnstile → Add widget for `callingagex.armedias.com`, `callingagex-staging.armedias.com` and `localhost`.
- Site key → `NEXT_PUBLIC_TURNSTILE_SITE_KEY` (web `.env` and the GitHub environment variable)
- Secret key → Supabase Captcha setting

**Enable both at the same time.** Once Supabase captcha is on, sign-ups without the widget are rejected.

## Known gaps (planned)
- **Invitation emails:** the inviter gets a link to share. Automatic emails arrive with the email provider (worker job).
- **Admin dashboard KPIs:** revenue, minutes and pool figures arrive with Stages 3 and 7.
- **Visual design:** the current UI is functional; branding and polish come in Stage 6.
