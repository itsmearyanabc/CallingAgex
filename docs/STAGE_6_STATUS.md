# Stage 6 — Customer dashboard: status

**Date:** 22 Nov 2026 · Design: [DESIGN_STAGES_6-7.md](DESIGN_STAGES_6-7.md) §Stage 6 · Live database: migration `0006_dashboard` applied. ARMEDIAS tables are unchanged (public 6, interns_portal 8, checked before and after). Calling Agex now has 43 tables in its own schema.

## What exists

| Area | Built | Verified by |
|---|---|---|
| Stats rollup | `call_stats_hourly`: one row per org × agent × campaign × hour (India time), kept exact by a trigger on `calls`. Existing calls were backfilled. Dashboards read the rollup, never the raw calls table. | DB tests (rollup = raw calls) |
| Dashboard `/app` | Minutes left (with "owed" when in deficit), calls today, 7-day answer rate, 30-day minutes used, live campaigns. A low-balance warning, a **14-day calls-by-outcome chart**, active campaigns with progress and the reason they are waiting, recent calls (hidden from viewers). The **getting-started checklist** is computed from real data and disappears when complete. | API tests |
| Analytics `/app/analytics` | Presets (7/30/90 days), custom dates, and agent and campaign filters in one row. KPI cards compare with the previous period of the same length. Calls-per-day stacked chart, a **"best time to call" heatmap** (answer rate by weekday × hour) and by-campaign and by-agent tables. | API tests |
| Charts | Hand-written SVG, no chart library. The colour palette was checked with the dataviz validator (separate light and dark steps, colourblind-safe order), with a legend, hover tooltips, a 2 px gap between stacked segments, and a **"Show as table"** view on every chart. | Rendered and checked in the browser (light and dark) |
| Notifications | A bell in the top bar with an unread count (refreshes every minute), mark one or all as read. Each notice has a minimum role, so viewers don't see billing items, and read status is per person. **Triggers:** minutes added, low balance (checked every 15 min, at most once per drop), campaign completed, campaign paused for minutes, campaign stopped by staff, agent live / updated / changes requested, CSV import finished, new team member. | API + worker tests |
| Help & support | A **Help** button opens a form (subject, message, the page it was sent from) plus the user's recent requests and their status. Staff get **`/admin/support`**: Open / Waiting / Closed tabs, assign to me, internal notes (never shown to the customer) and reply by email. | API tests |
| Call export | **Download CSV** on `/app/calls` (follows the outcome filter). Up to 50,000 rows, India time, UTF-8 with BOM so Excel shows names correctly, and spreadsheet-formula injection neutralised. No internal fields or provider IDs are exported. | API + shared tests |

**Totals:** 225 automated tests pass (DB 56, API 82, shared 52, worker 27, providers 8).

## Not done in this stage (deliberately)
- **Email copies of notifications and notification preferences** (`/me/notification-prefs`): these wait for the email provider. Notifications are in-app only for now.
- **Playwright per-role E2E tests and the Lighthouse ≥ 90 check** from the acceptance list: planned for Stage 7 launch readiness, together with the "no provider name anywhere" scan. A grep of the web app finds no provider name today.
- The CSV export runs in the request (fine for tens of thousands of rows). It moves to a background job if customers exceed 50,000 calls per export.

## Not yet seen with real data
The dashboard and analytics pages were checked through API tests and a local chart render with sample data. The live database has no customer organizations or calls yet. The first real campaign will be the first end-to-end look.
