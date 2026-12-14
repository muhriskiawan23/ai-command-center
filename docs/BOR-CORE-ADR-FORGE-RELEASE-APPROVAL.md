# BOR Core decision record for Forge release approval

Status: Offline evaluation for F5 and G5.

## Decision

Use the existing single-use approval store and scoped journal for local release bookkeeping. A merge proposal binds the GitHub identity and repository IDs, PR number, base ref, exact head and base SHAs, and merge method. The evaluation supports squash merges targeting `refs/heads/main`. A deployment proposal independently binds the same identity scope, environment, target, source SHA, artifact digest and previous version. Requiring an existing previous version limits this evaluation to deployments with a rollback target.

The release start requires a matching canonical approval and a recent observation supplied by trusted server code. The observation must match the exact proposal. The journal pins its admission reference to the action digest and consumes approval in the same transaction as the start event and outbox. Validation or a database failure leaves approval unused. The generic start path is blocked for new merge and deploy events. Existing journal events still replay.

The evaluation can finish a release step as uncertain. A definitive result needs an independently verified provider receipt and a separately reviewed journal path. No API action or execution permission is produced here.

## Runtime gate

A real adapter must obtain the observation and independently verify the result in the scoped GitHub installation or deployment account. Dispatch must check the expected target again, using the provider's conditional write support and protection of any conditions the provider does not check atomically. An ambiguous effect is held for reconciliation. Deploy needs a separate owner approval after the build is pinned, plus verified rollback availability. G5 remains open until those checks and the isolated runner are rehearsed.
