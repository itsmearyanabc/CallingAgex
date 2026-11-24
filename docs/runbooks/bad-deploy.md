# Bad deploy

1. Re-deploy the previous release tag (GitHub → Actions → deploy-production → run with the
   previous tag).
2. Migrations are additive (expand/contract), so the old code keeps working with the new schema.
   Never roll back by dropping tables or columns.
3. Check Admin → **System** and **Alerts**; run the app smoke test.
4. Fix forward on a branch, test on staging, then deploy again.
