# Managed Agent commercial release boundary (offline)
 
The managed session adapter and local SQLite proofs are not production authorization. Keep BOR_OPENAI_AGENTS_ENABLED disabled in production.
 
## Verified provider contract
 
- [Manage sessions](https://developers.openai.com/api/docs/guides/agents-api/sessions/manage): spend control is best effort; recorded spend is floored to whole USD cents, can lag, and actual charges can exceed the limit.
- [Organization Costs API](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/costs): daily aggregation includes project, user, key, line item, API source and completion window; it does not expose a session ID grouping.
- A terminal root, a verified artifact, a zero consumed reading and a successful cancellation acknowledgement are not final financial evidence.
 
## Required gates
 
1. Verify actual all-in session-level cost attribution, including hosted environment and subagents, and a documented finality/reconciliation contract. Do not infer an individual customer charge from aggregate costs shared by multiple runs.
2. Establish a funded, reviewed exposure policy that can handle costs exceeding the provider's soft limit. The synthetic hold of limitCents * 10000 is not that policy.
3. Integrate the original commercial ledger with an atomic owner-bound hold, claim, accepted-session pin, cancellation, and final receipt; preserve unresolved holds on uncertain outcomes. No synthetic database in production.
4. Establish a trusted artifact source and verify result bytes and ownership before a separate Forge review; no automatic publication, merge or deployment.
5. Complete exact-candidate hosted tests and release approval.
 
## Alternative route
 
Evaluate the existing bounded Responses API agent path for tasks that fit its supported text-only tariff and tool restrictions. Preserve the same BOR Core task identity, journal and ownership; do not silently switch providers or claim parity with managed coding environments. Managed sessions remain a disabled optional transport until their financial contract is demonstrably safe.
 
No paid calls, live migrations, customer debits, or production activation are authorized by this document.
