# Restore from backup (and the quarterly drill)

Backups: Supabase daily backups (Pro plan) + our nightly encrypted dump of the `callingagex`
schema (`infra/scripts/backup-db.sh`). Our dump covers only Calling Agex; ARMEDIAS data is
never touched by it.

## Drill (before launch, then every quarter) — target under 2 hours
1. Create a scratch Supabase project (free tier is fine) or a local Postgres 15+.
2. Download the newest dump: `rclone copy b2:callingagex-backups/daily/<file> .`
3. Decrypt with the private key kept OFF the VPS: `age -d -i key.txt <file> > restore.dump`
4. Create the roles first (from `packages/db/bootstrap`), then:
   `pg_restore --no-owner --dbname "$SCRATCH_URL" restore.dump`
5. Check: `select * from callingagex.check_wallet_invariants();` returns no rows; row counts of
   organizations, purchases and calls look right.
6. Write down the date and how long it took. Delete the scratch project.

## Real restore
Prefer Supabase point-in-time / daily restore for the whole project only if ARMEDIAS agrees,
since it affects every schema. To restore Calling Agex alone, restore the dump into a
new schema name, compare, and copy back the affected rows. Never drop the live schema.
