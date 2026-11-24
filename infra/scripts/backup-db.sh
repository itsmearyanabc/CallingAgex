#!/usr/bin/env bash
# Nightly off-site backup of the Calling Agex schema (design §7.10-A).
#
# Dumps ONLY the `callingagex` schema (never the rest of the ARMEDIAS database), encrypts the
# dump with `age` so the storage provider can't read it, uploads it with `rclone`, and prunes
# old copies (14 daily + 12 monthly).
#
# Needs on the VPS: postgresql-client (pg_dump 15+), age, rclone (remote configured with
# `rclone config`, e.g. Backblaze B2 or Google Drive).
#
# Environment (put in /etc/callingagex/backup.env, chmod 600, owned by root):
#   BACKUP_DATABASE_URL   callingagex_app connection string (direct, port 5432)
#   BACKUP_AGE_RECIPIENT  public key from `age-keygen` (keep the PRIVATE key off the VPS!)
#   BACKUP_RCLONE_REMOTE  e.g. b2:callingagex-backups
#
# Cron (root):  20 3 * * *  /opt/callingagex/infra/scripts/backup-db.sh >> /var/log/callingagex-backup.log 2>&1
set -euo pipefail

ENV_FILE="${BACKUP_ENV_FILE:-/etc/callingagex/backup.env}"
# shellcheck disable=SC1090
[ -f "$ENV_FILE" ] && source "$ENV_FILE"
: "${BACKUP_DATABASE_URL:?set BACKUP_DATABASE_URL}"
: "${BACKUP_AGE_RECIPIENT:?set BACKUP_AGE_RECIPIENT}"
: "${BACKUP_RCLONE_REMOTE:?set BACKUP_RCLONE_REMOTE}"

stamp="$(TZ=Asia/Kolkata date +%Y-%m-%d)"
day_of_month="$(TZ=Asia/Kolkata date +%d)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

file="callingagex-${stamp}.dump.age"
echo "[$(date -Is)] dumping schema callingagex"
pg_dump "$BACKUP_DATABASE_URL" --schema=callingagex --format=custom --no-owner --no-privileges \
  | age --recipient "$BACKUP_AGE_RECIPIENT" > "$work/$file"

size=$(wc -c < "$work/$file")
if [ "$size" -lt 1024 ]; then
  echo "backup suspiciously small ($size bytes) — aborting" >&2
  exit 1
fi

rclone copyto "$work/$file" "$BACKUP_RCLONE_REMOTE/daily/$file"
if [ "$day_of_month" = "01" ]; then
  rclone copyto "$work/$file" "$BACKUP_RCLONE_REMOTE/monthly/$file"
fi

# Retention: 14 daily, 12 monthly.
rclone delete --min-age 15d "$BACKUP_RCLONE_REMOTE/daily"
rclone delete --min-age 370d "$BACKUP_RCLONE_REMOTE/monthly"
echo "[$(date -Is)] uploaded $file ($size bytes)"
