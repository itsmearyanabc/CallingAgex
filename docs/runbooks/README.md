# Runbooks

One page per incident. Each starts with **how you notice**, then numbered steps. Keep them short
and update them after every real incident.

| Runbook | When |
|---|---|
| [pool-low.md](pool-low.md) | Pool coverage alert, or calling paused with "provider pool empty" |
| [provider-outage.md](provider-outage.md) | Provider errors alert, campaigns stuck "waiting" |
| [key-rotation.md](key-rotation.md) | Rotating the provider API key, or a suspected leak |
| [worker-down.md](worker-down.md) | "Worker silent" alert |
| [vps-down.md](vps-down.md) | Site unreachable |
| [restore.md](restore.md) | Restoring from backup, and the quarterly restore drill |
| [billing-dispute.md](billing-dispute.md) | A customer says they were charged wrongly |
| [complaint.md](complaint.md) | Complaint about a customer's calls, or abusive use |
| [data-requests.md](data-requests.md) | Deletion/access requests and suspected data breach |
| [bad-deploy.md](bad-deploy.md) | A release broke something |
| [voice-engine-go-live.md](voice-engine-go-live.md) | Switching calling to our own voice engine; first real call |

**Alert channels:** the admin panel (Alerts page, dashboard strip) always; Telegram when
`TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are set for the worker and API. External uptime
monitoring (e.g. Uptime Kuma or Cloudflare health checks on `/api/ready?worker=1` and `/healthz`)
covers the case where the whole VPS is down.
