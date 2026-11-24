# Provider pool low or empty

**You notice:** alert "Provider pool covers 1.1× …" (warning below 1.2×, critical below 1.0×), or
the System page shows calling paused with reason `provider_pool_empty`.

1. Open the provider's console and note the remaining minutes.
2. Admin → **Provider & pool** → record that balance (the estimate resets to it).
3. Top up with the provider so coverage is at least **1.5×** unused customer minutes
   (aim for 2× before big campaigns). Record the new balance again.
4. If calling was paused: Admin → **Voice agents** → resume calling, with a reason.
5. Check Admin → **Campaigns**: blocked campaigns continue on their own within a minute.
6. If customers were affected for long, add a note on their organizations.
