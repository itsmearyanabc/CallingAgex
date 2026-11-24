# Data requests and suspected breach

## Deletion / access request
1. Verify who is asking: the customer's organization owner, or a person they called (handled
   through the customer, who is the data fiduciary for their contacts).
2. Contacts: the customer deletes the contact in **Contacts** (personal data is cleared); for a
   person called, also add the number to the do-not-call list.
3. Transcripts are cleared automatically after the organization's retention period; for an
   urgent request, staff can clear a call's transcript in the database (record it in an org note).
4. Confirm completion in writing.

## Suspected breach
1. Contain: rotate secrets (DB password, Supabase secret key, provider key; see
   [key-rotation.md](key-rotation.md)), revoke sessions in Supabase, block the access path.
2. Assess scope from the audit log, `provider_api_log`, Supabase and nginx logs.
3. ⚖️ Notify the Data Protection Board and affected people as the DPDP Rules require, and the
   affected customers. Do this with counsel.
4. Write a post-mortem.
