# DOKU and Library staging provisioning
Candidate CI run 51793603078 passed, including the representative legacy migration fixture. This is not a remote migration test.
## Proposed resources
- Existing D1 candidate: bor-ai-commercial-billing-staging. Do not create an eleventh database.
- New private R2 bucket: bor-ai-library-staging. No public access or custom domain.
- Proposed staging-only bindings: BOR_COMMERCIAL_DB and BOR_LIBRARY_BUCKET.
## Execution gates
1. Verify staging environment bindings and all access paths; confirm no production traffic.
2. Obtain an authorized D1 backup and verify recovery in an isolated environment before writing.
3. Compare complete existing schema against candidate migration objects; abort on conflicts.
4. Verify dedicated provisioning credential scope for R2. Use a protected manual workflow, exact bucket name, no deletion, no public access configuration.
5. Apply ordered candidate SQL only to the verified staging database using a dedicated migration credential and explicit environment approval.
6. Verify schema, foreign keys, quota admission, conditional R2 writes, object deletion and recovery using synthetic accounts and files.
7. Keep all public routes and commercial activation disabled until end-to-end tests pass.
## Outstanding
No backup, remote migration or staging deployment has been performed. Staging bucket creation was accepted in successful run 51795788966 using BOR_LIBRARY_R2_PROVISION_TOKEN after PR #852. Independent privacy, inventory and storage attestation remain required. R2 audit run 51793433334 verified read access only. Existing environment protection must not be bypassed.

## Privacy verification
PR #853 added the protected read-only privacy audit. Run 51796872662 succeeded: bor-ai-library-staging exists, managed public URL disabled, no custom domains. Worker-mediated access, cross-account authorization and object operations remain untested. No remote D1 migration or application deployment performed.

## Migration credential preflight
PR #854, run 51798059984: read-only query succeeded using the protected migration credential on the exact named commercial billing staging target. 167 schema objects, zero doku_/library_ prefix conflicts. Write authorization, complete dependency analysis, backup and recovery are not established by this check. No migration applied.
