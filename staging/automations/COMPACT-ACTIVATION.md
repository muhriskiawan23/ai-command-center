# Reminder activation without adding Worker variables — review only

Production currently uses a compact v1 core profile and the Workers Free plan. The observed release attested 72 total bindings (different from the variables + secrets limit); adding new plain text slots is not assumed safe. Do not remove any existing binding or change plan. No production activation or configuration change is made here.

The existing `BOR_CORE_RELEASE_CONFIG` binding accepts a new v5 envelope that nests the **unchanged** actual v1/v2/v3/v4 profile as `base` and adds a single mode `reminders`. Placeholder example, not a production value:

```json
{"version":5,"base":{"version":1,"enabled":[]},"reminders":"off"}
```

For production use, copy the complete attested current core profile into base, not this example. Do not alter its version, list, cleanup/dispatcher latches, quotas or other bindings. The original core validator handles the nested profile, so v2/v3 attempt caps and v4 dispatcher eligibility are preserved. The runtime preserves old raw flag behavior only when no compact release config is present (e.g. local staging). Raw reminder flag overrides in compact mode cannot activate reminders. Invalid mode leaves reminders off. Unknown envelope fields or invalid base fail closed using existing safety behavior.

- off: both derived reminder flags false.
- armed: tick true, UI false; no user data access or delivery.
- enabled: both derived flags true.

Prior to any production change, confirm both PRs merged with green CI; separately approved additive reminder migration completed and attested; current active profile, Worker version, Cron set, and binding parity verified; candidate Cron not in use. Do not run legacy migrations. Deploy new code with existing profile unchanged using the established reviewed pipeline; await explicit approval first. Then request a separate settings change: wrap the exact current profile in v5 armed, verify old resolved flags and quotas identical, and verify physical binding set/count unchanged. Request approval to register the candidate Cron, then check Cron parity and propagation before separately requesting enabled mode. Use bounded production smoke tests only with explicit approval. Keep users informed that delivery is app inbox only.

For rollback, set mode off first. This version reserves the exact dedicated minute Cron regardless of flags, so even a disabled or invalid profile does not dispatch unrelated cleanup. Confirm no existing Cron conflicts before deployment, and remove only the reminder Cron with approval. Wait for propagation before reverting to an older Worker version that might not reserve the expression. Restore the exact original inner profile **before** rolling back code to a version that cannot parse the v5 envelope. Never delete additive tables on ordinary rollback.

If the live profile/bindings drift or cannot be attested, stop rather than substituting guessed values. 
