# Calling Agex — VPS & database bootstrap (one-time)

Target: the shared ARMEDIAS Hostinger VPS (Ubuntu 26.04, 1 vCPU, nginx, Docker, PM2 running `armedias`).
**Nothing here modifies the armedias.com site, its nginx server block, its PM2 process, or ARMEDIAS
database objects.** Steps marked ⚠️ touch shared things; do them in a quiet hour with a Hostinger
browser console open as a fallback.

---

## A. Database (shared ARMEDIAS Supabase project)

1. Supabase Dashboard → ARMEDIAS project → **SQL editor** → paste and run
   `packages/db/bootstrap/bootstrap.sql`. It creates only:
   - role `callingagex_app` (no superuser, max 15 connections, 30 s statement timeout)
   - schemas `callingagex` and `callingagex_jobs`, owned by that role
2. In the SQL editor, set its password (generate 32+ random characters, store in your password manager):
   `alter role callingagex_app with password '<password>';`
3. **Do not** add `callingagex` to _Settings → API → Exposed schemas_.
4. Connection string for the app (Settings → Database → Connection string → **Session pooler**, port 5432),
   with the user changed to `callingagex_app.<project-ref>`:
   `postgresql://callingagex_app.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres`
5. Staging and production share this project: staging uses the same schemas (Stage 1 has no customer data).
   ⚠️ Before real customers, decide whether staging gets its own schema pair; see DESIGN_STAGES_1-3 "Shared database".

## B. Server

### B1. Security fixes from the audit (S1–S5, one at a time)

```bash
# S4 — make sure armedias restarts after reboot, then update ⚠️ (~1–2 min downtime for armedias.com)
pm2 startup systemd -u root --hp /root   # run the command it prints, if any
pm2 save
apt update && apt upgrade -y && reboot

# S1 — first confirm nginx proxies armedias.com to port 3001:
grep -R "proxy_pass" /etc/nginx/sites-enabled/armedias.com
# only if it shows 127.0.0.1:3001 (or localhost:3001):
ufw delete allow 3001/tcp
```

### B2. Deploy user (S3)

```bash
adduser --disabled-password --gecos "" deploy
usermod -aG docker deploy           # note: docker group ≈ root on this box; key is restricted below
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
# Add YOUR personal key (normal shell access) and the CI key (forced command) to
# /home/deploy/.ssh/authorized_keys — see infra/scripts/ci-entry.sh for the CI line format.
chmod 600 /home/deploy/.ssh/authorized_keys && chown deploy:deploy /home/deploy/.ssh/authorized_keys
```

After you've confirmed you can log in as `deploy` with your key in a **second** terminal ⚠️:
set `PermitRootLogin prohibit-password` and `PasswordAuthentication no` in `/etc/ssh/sshd_config`,
then `systemctl reload ssh`.

### B3. Calling Agex directories

```bash
install -d -m 750 -o deploy -g deploy /opt/callingagex /opt/callingagex/bin
install -d -m 700 -o deploy -g deploy /opt/callingagex/production /opt/callingagex/staging
echo "itsmearyanabc" > /opt/callingagex/ghcr_owner
# copy from the repo:
#   infra/docker-compose.yml        -> /opt/callingagex/docker-compose.yml
#   infra/scripts/deploy.sh         -> /opt/callingagex/bin/deploy.sh      (chmod 755)
#   infra/scripts/ci-entry.sh       -> /opt/callingagex/bin/ci-entry.sh    (chmod 755)
#   infra/scripts/update-cloudflare-ips.sh -> /opt/callingagex/bin/        (chmod 755, root runs it)
chown -R deploy:deploy /opt/callingagex
```

Env files (mode 600, owner deploy), one set per environment in `/opt/callingagex/<env>/`:

- `api.env`: `NODE_ENV=production`, `LOG_LEVEL=info`, `APP_URL=https://callingagex.armedias.com`,
  `DATABASE_URL=<session pooler URL as callingagex_app>`, `DATABASE_POOL_MAX=5`,
  `SUPABASE_URL`, `SUPABASE_JWKS_URL`, `SUPABASE_SECRET_KEY` (server-only)
- `worker.env`: `NODE_ENV=production`, `LOG_LEVEL=info`, `DATABASE_URL=<same>`
- `web.env`: `NODE_ENV=production`

The pool size and the role's 15-connection cap add up: api 5 + worker 3 + job queue 3 = 11 for one
environment. Keep staging stopped when not in use.

### B4. Pull access to private images

Create a GitHub fine-grained token with **read:packages** only, then as `deploy`:
`echo <token> | docker login ghcr.io -u itsmearyanabc --password-stdin`

### B5. nginx ⚠️ (reload only, no restart)

```bash
install -d -m 700 /etc/ssl/callingagex
# Cloudflare Dashboard → armedias.com → SSL/TLS → Origin Server → Create certificate for
#   callingagex.armedias.com, callingagex-staging.armedias.com   (RSA, 15 years)
# save as /etc/ssl/callingagex/origin.pem and origin.key (chmod 600)

cp infra/nginx/snippets/*.conf /etc/nginx/snippets/
/opt/callingagex/bin/update-cloudflare-ips.sh            # creates the Cloudflare IP snippets
cp infra/nginx/callingagex.conf /etc/nginx/sites-available/callingagex.conf
ln -s /etc/nginx/sites-available/callingagex.conf /etc/nginx/sites-enabled/callingagex.conf
nginx -t && systemctl reload nginx
```

### B6. Cron (root)

```cron
# Refresh Cloudflare ranges monthly
17 3 1 * * /opt/callingagex/bin/update-cloudflare-ips.sh >> /var/log/callingagex-cfips.log 2>&1
# Staging runs on demand only — stop it every night
30 23 * * * su deploy -c "/opt/callingagex/bin/deploy.sh stop staging" >> /var/log/callingagex-staging.log 2>&1
# Keep disk tidy
0 4 * * 0 docker image prune -af --filter "until=168h" >/dev/null 2>&1
```

## C. Cloudflare (armedias.com zone, already active)

- DNS: add `callingagex` and `callingagex-staging` → A → VPS IP, **Proxied**. Leave every existing record alone.
- SSL/TLS mode: check the current zone mode first. **Full (strict)** is required for Calling Agex. If the zone
  is on Flexible/Full because of armedias.com, add a Configuration Rule for hostname `callingagex*.armedias.com`
  → SSL: Full (strict) instead of changing the whole zone.
- Zero Trust → Access: protect `callingagex-staging.armedias.com` and `callingagex.armedias.com/admin*` (staff emails, OTP).
- Leave Bot Fight Mode **off** (zone-wide on the free plan).

## D. GitHub

Repository → Settings:

- **Visibility: private** (do this before anything else is pushed).
- Secrets (Actions): `VPS_HOST`, `VPS_SSH_PORT` (optional), `VPS_SSH_KEY` (CI private key), `VPS_KNOWN_HOSTS`
  (`ssh-keyscan -p 22 <host>`), `MIGRATION_DATABASE_URL` (callingagex_app session-pooler URL).
- Environments: `staging` and `production` (production: required reviewer = you).
- Variables per environment: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`,
  `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `NEXT_PUBLIC_SITE_URL` (`https://callingagex-staging.armedias.com` /
  `https://callingagex.armedias.com`).
- Branch protection on `main`: PR required, CI must pass.

## E. Monitoring (external, free)

UptimeRobot: HTTPS monitors on `https://callingagex.armedias.com/healthz` and
`https://callingagex.armedias.com/api/ready?worker=1` (5 min interval, alert by email/Telegram).
