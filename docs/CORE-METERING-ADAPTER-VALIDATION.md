# BOR Core unified cost and adapter validation (offline only)

Roadmap V2 BOR-008 / UMI-009 / UMI-011. This batch is not production integration.

| Requested work | Implemented | Remaining |
|---|---|---|
| Actual capability adapters | Local composition of existing Research evidence, opt-in Memory and Studio document-coverage bridges with existing Core plan/state and text ledger | Actual Chat, agent, automation, Forge, Studio generation and all live adapters; server authentication, approval and artifact handoff |
| Unified tool cost | Typed fixture tool-call and external-request rate contract | Authoritative per-tool units/rates, durable non-text reservations and settlement; no tool invocation |
| Image, voice, embedding, external | Typed fixture arithmetic (image count, audio milliseconds per minute, embedding input tokens per million, external requests) | Provider-specific modality/quality/direction rates, authenticated usage receipts, actual cost proof and shared durable settlement |
| Multi-agent and retries | Explicit planned text attempts, conservative total cap, one additional planned text quality pass per agent step; ambiguous outcome stops downstream | Native runtime agent routing, quality-based retry decisions, independent review of retries and failure policies |
| Cross-capability E2E | Local synthetic text scenario using actual read-only bridge implementations, Core plan/state and D1-shaped ledger | Full hosted runtime adapters and actual feature execution, user authorization, production gate |

The typed fixture meter rounds each dimension up and does not equate image/audio/tool units with text tokens. Unknown, zero, mismatched or over-ceiling usage cannot authorize settlement. All non-text calculations are advisory; no non-text debits are made. The existing SQL journal is text-specific and must not be fed fabricated token counts to simulate other modalities.

The local scenario passes only counts and availability flags, never memory text or document content, to the synthetic model adapter. It does not implement real artifact transport, actual workspace authorization or external side effects. Planned retries are not automatically triggered on timeouts or unknown provider outcomes. The planned retry is an explicit additional text pass after measured settlement, not a retry of a failed external write. Maximum costs are conservative fixture values, not real provider rates or a price change.

No deployment, remote migration, payment gateway, URL Reader configuration, paid calls or financial activation. G10 / UMI-012 HOLD.
