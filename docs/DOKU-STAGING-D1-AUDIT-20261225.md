# DOKU staging D1 audit — 2026-12-25

Evidence: GitHub Actions run 51791662160, successful read-only schema inventory.

- bor-ai-commercial-billing-staging: 122 table/trigger objects; no names beginning doku_ or library_.
- bor-ai-billing-staging: 117 table/trigger objects; no names beginning doku_ or library_.

Preferred candidate: bor-ai-commercial-billing-staging. This is not an attestation of isolation or permission to migrate. Existing DANA tables and triggers must remain intact.

Before remote migration: verify Worker bindings and staging isolation, verify backup and restoration, validate exact candidate SQL against existing schema, obtain appropriate write authorization, and keep all commercial and Library route gates disabled. No customer rows were queried in the inventory.

R2 inventory remains blocked by HTTP 403 with both repository credentials. The dedicated production environment audit secret must only be used through its existing environment protections. No production migration or deployment authorized by this record.

## Worker binding audit
Run 51792212789 completed successfully. Listed Worker scripts reference bor-ai-billing-staging through bor-ai-billing-staging/BILLING_DB and bor-ai-dana-pilot-private/DANA_PILOT_DB. No reference to bor-ai-commercial-billing-staging was returned by this scan. This is not proof of exclusive isolation: service environments, other access paths and inventory completeness remain unverified. Do not migrate yet. Candidate CI run 51792212682 succeeded.

## Dedicated R2 audit
PR #850 merged the manual audit workflow only. Run 51793433334 succeeded using the dedicated environment audit credential. Two buckets were returned; zero matched the Library naming pattern. Existing bucket suitability, write permissions, isolation and provisioning remain unverified. Earlier R2 HTTP 403 findings apply to the repository credentials, not the dedicated audit credential. No resource mutation performed.
