# VPS down

**You notice:** uptime monitor alert; the site doesn't load. (The database is on Supabase, so no
data is lost when the VPS is down.)

1. Check Hostinger's status page and the VPS panel; reboot from the panel if it is hung.
2. After boot: `systemctl status nginx docker`, then `docker compose -p callingagex-production ps`.
   PM2 apps (the ARMEDIAS site) come back independently.
3. If the VPS is lost: follow `infra/scripts/bootstrap-vps.md` on a new VPS (≈ 1 hour), copy the
   env files from your password manager, deploy the last release tag, then point the Cloudflare
   DNS record at the new IP.
4. Check Admin → **System** and **Alerts** once it is back.
