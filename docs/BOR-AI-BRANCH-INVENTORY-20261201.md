# BOR AI branch inventory — 2026-12-01

Read-only inventory of 473 branch names (all 6 pages), including the new offline review branch. No branches deleted, renamed, rebased or force-pushed. Prefix categories do not establish merge status or obsolescence; each branch must be reviewed before any future archival decision.

Protect `main`, `feature/bor-ai-intelligent-search-v3-20261129` (PR #461), `backup/bor-ai-v3-20261129`, and all historical refs. This inventory is a documentation snapshot, not a deletion plan.

| Prefix | Count |
| --- | ---: |
| audit | 10 |
| backup | 1 |
| bor-ai | 69 |
| chore | 10 |
| ci | 2 |
| cleanup | 3 |
| codex | 1 |
| copilot | 1 |
| diagnostic | 3 |
| docs | 38 |
| download | 1 |
| evaluation | 9 |
| feat | 86 |
| feature | 3 |
| fix | 126 |
| integration | 1 |
| ops | 18 |
| qa | 1 |
| recovery | 1 |
| refactor | 1 |
| release | 10 |
| review | 3 |
| root | 8 |
| safety | 5 |
| security | 31 |
| staging | 1 |
| test | 29 |
| ui | 1 |

## Complete name inventory

### audit (10)

- `audit/billing-production-readiness-economics-20261119`
- `audit/cloudflare-d1-readonly-metadata-20261120`
- `audit/image-resource-lifecycle-readonly-20261122`
- `audit/p0-journal-live-write-surface-gate-20261123`
- `audit/private-egress-vpc-readiness`
- `audit/production-readonly-url-reader-20261113`
- `audit/production-release-drift-20261113`
- `audit/read-only-production-web-capabilities-20261121`
- `audit/vpc-service-binding-id`
- `audit/worker-vpc-runtime-readiness`

### backup (1)

- `backup/bor-ai-v3-20261129`

### bor-ai (69)

- `bor-ai/about-modal`
- `bor-ai/adaptive-model-gateway-phase-a`
- `bor-ai/artifact-first-writing`
- `bor-ai/audit-fixes`
- `bor-ai/audit-fixes-auto`
- `bor-ai/automatic-production-deploy`
- `bor-ai/autonomous-pipeline`
- `bor-ai/browser-pdf-ocr`
- `bor-ai/checklist-generator`
- `bor-ai/collaboration-stage-1`
- `bor-ai/email-draft-generator`
- `bor-ai/fix-about-dialog`
- `bor-ai/fix-cloudflare-secret-deploy-order`
- `bor-ai/fix-daily-usage-refund`
- `bor-ai/fix-memory-review-findings`
- `bor-ai/hybrid-capability-roadmap`
- `bor-ai/link-reader-content-coverage`
- `bor-ai/link-reader-reliability`
- `bor-ai/local-csv-analysis`
- `bor-ai/local-excel-analysis`
- `bor-ai/local-powerpoint-analysis`
- `bor-ai/local-xlsx-analysis`
- `bor-ai/model-observability-quality-eval`
- `bor-ai/observability-quality-evaluation`
- `bor-ai/pdf-export-print`
- `bor-ai/pdf-scan-detection`
- `bor-ai/phase-2-citation-hardening`
- `bor-ai/phase-2-search-curated-knowledge`
- `bor-ai/phase-2-search-curated-knowledge-final`
- `bor-ai/phase-2-search-curated-knowledge-release`
- `bor-ai/phase-2-search-curated-knowledge-release2`
- `bor-ai/phase-2-search-curated-knowledge-verify`
- `bor-ai/phase-2-search-curated-knowledge-verify2`
- `bor-ai/post-merge-roadmap-truth`
- `bor-ai/remove-prompt-library`
- `bor-ai/stage-02-quality-hardening`
- `bor-ai/stage-03-public-google-auth`
- `bor-ai/stage-05-chat-core`
- `bor-ai/stage-06-input-audit`
- `bor-ai/stage-07-daily-limits`
- `bor-ai/stage-10-modes`
- `bor-ai/stage-11-memory`
- `bor-ai/stage-12-reliability-release`
- `bor-ai/stage-13-archive-restore`
- `bor-ai/stage-13-chat-rename`
- `bor-ai/stage-13-chat-search-rename`
- `bor-ai/stage-13-conversation-search`
- `bor-ai/stage-13-edit-resend-regenerate`
- `bor-ai/stage-13-export-conversations`
- `bor-ai/stage-13-history-pagination`
- `bor-ai/stage-13-pin-conversations`
- `bor-ai/stage-13-stop-generation`
- `bor-ai/stage-14-usage-visibility`
- `bor-ai/stage-15-chat-idempotency`
- `bor-ai/stage-16-answer-feedback`
- `bor-ai/stage-17-prompt-templates`
- `bor-ai/stage-18-source-citations`
- `bor-ai/stage-19-citation-hardening`
- `bor-ai/stage-19-citation-integrity`
- `bor-ai/stage-19-web-research-foundation`
- `bor-ai/stage-21-pdf-reader`
- `bor-ai/stage-31-github-repository-reader`
- `bor-ai/stage-31b-github-app-oauth`
- `bor-ai/stage-31b-github-app-setup-guide`
- `bor-ai/telegram-bot`
- `bor-ai/telegram-profile-commands`
- `bor-ai/web-research-page-grounding`
- `bor-ai/widget-public-api`
- `bor-ai/workers-ai-model-inventory`

### chore (10)

- `chore/156-cloudflare-infra-auth-preflight`
- `chore/156-vpc-capability-probe`
- `chore/cloudflare-audit-step-summary`
- `chore/expand-cloudflare-egress-inventory`
- `chore/one-shot-ai-diagnostic-release-20261119`
- `chore/stage2-d1-safe-resume-import-fix-20261116`
- `chore/stage2-d1-sandbox-pin-fix-20261116`
- `chore/stage2-remote-d1-dispatch-20261116`
- `chore/stage2-remote-d1-internal-table-fix-20261116`
- `chore/tavily-live-verification-20261109`

### ci (2)

- `ci/156-provision-dedicated-tunnel`
- `ci/sandbox-egress-proof-156`

### cleanup (3)

- `cleanup/atomic-do-staging-upgrade-receipt-20261123`
- `cleanup/retire-closed-do-staging-dispatch-20261123`
- `cleanup/synthetic-d1-drill-provenance-20261123`

### codex (1)

- `codex/plugin-capability-status-20261119`

### copilot (1)

- `copilot/checklist-export-foundation`

### diagnostic (3)

- `diagnostic/chat-smoke-20261119`
- `diagnostic/live-vision-failure-20261119`
- `diagnostic/one-time-workers-ai-tail-20261119`

### docs (38)

- `docs/156-current-audit-and-hosted-gates`
- `docs/156-privacy-code-review`
- `docs/156-private-tunnel-rollout-plan`
- `docs/156-production-readiness-gate`
- `docs/approve-bor-ai-usd-plan-prices-20261117`
- `docs/capability-matrix-and-roadmap-baseline`
- `docs/capability-matrix-sync-after-pr113`
- `docs/clarify-worker-dns-rebinding-boundary`
- `docs/image-launch-runbook-safety-20261122`
- `docs/issue-156-egress-architecture-decision`
- `docs/midtrans-sandbox-financial-gates-20261113`
- `docs/monetization-architecture-20261113`
- `docs/nov9-release-egress-audit`
- `docs/post-merge-security-release-sync-20261109`
- `docs/post-pr128-security-release-evidence-20261109`
- `docs/post-pr129-release-sync-20261109`
- `docs/post-pr133-release-sync-20261109`
- `docs/post-pr160-163-release-status`
- `docs/prelaunch-independent-gates-20261121`
- `docs/private-egress-runtime-evidence`
- `docs/production-status-and-live-smoke`
- `docs/reconcile-live-search-evidence-2026-11-09`
- `docs/reconcile-pr157-retry-live-smoke`
- `docs/record-dual-production-deploy-20261109`
- `docs/record-pr154-vpc-audit-result`
- `docs/refresh-link-reader-audit-20261109`
- `docs/refresh-release-evidence-pr150`
- `docs/roadmap-and-knowledge-sync-after-pr115`
- `docs/roadmap-model-evaluation-sync`
- `docs/roadmap-sync-after-pr117`
- `docs/sync-release-evidence-20261109`
- `docs/tavily-account-billing-evidence-20261113`
- `docs/tavily-live-smoke-release-verification`
- `docs/tavily-postmerge-roadmap-20261109`
- `docs/tavily-provider-privacy-billing-gates-20261113`
- `docs/tavily-provider-readiness-20261113`
- `docs/tavily-rollout-evidence-20261113`
- `docs/tavily-security-privacy-support-questions-20261113`

### download (1)

- `download/marketing-preview-5a2985d0`

### evaluation (9)

- `evaluation/add-blinded-review-consensus`
- `evaluation/add-blinded-review-packets`
- `evaluation/add-manual-benchmark-runner`
- `evaluation/add-model-advancement-decision-engine`
- `evaluation/add-model-decision-gates`
- `evaluation/add-result-capture-and-reporting`
- `evaluation/expand-bilingual-benchmark`
- `evaluation/fix-cost-and-token-aggregates`
- `evaluation/post-unblinding-model-selection`

### feat (86)

- `feat/156-render-egress-entrypoint`
- `feat/156-verified-url-reader-transport`
- `feat/account-experience-readable-answers-20261118`
- `feat/agent-activity-living-b-20261124`
- `feat/auto-language-tagline`
- `feat/backup-second-run-receipt-readonly-20261123`
- `feat/billing-account-status-ui-20261119`
- `feat/billing-auth-sandbox-provider-reconcile-20261119`
- `feat/billing-authenticated-shadow-account-readonly-20261119`
- `feat/billing-ledger-fx-lock-refund-foundation-20261119`
- `feat/billing-manual-subscription-lifecycle-offline-20261119`
- `feat/billing-staging-session-lifecycle-simulate-20261119`
- `feat/billing-synthetic-usage-reservations-20261119`
- `feat/bor-ai-capability-clarity`
- `feat/bor-ai-feedback-report`
- `feat/bor-ai-offline-usd-idr-plan-quote-20261119`
- `feat/browser-automation-safety-foundation-20261121`
- `feat/chat-first-image-assistant-20261121`
- `feat/chat-recovery-journal-offline-prototype-20261122`
- `feat/chat-recovery-mutation-quality-20261122`
- `feat/chat-style-attachment-flow-20261119`
- `feat/claude-style-compact-sidebar`
- `feat/credit-ledger-schema-20261113`
- `feat/credit-metering-primitives-20261113`
- `feat/duitku-sandbox-20261119`
- `feat/duitku-v2-sandbox-contract-and-gates-20261119`
- `feat/enable-readonly-billing-shadow-production-20261120`
- `feat/evaluation-finance-source-cases`
- `feat/failed-backup-partial-r2-metadata-audit-20261123`
- `feat/first-party-public-reader-safe-20261121`
- `feat/free-plan-direct-chat-truthful-benefits-20261117`
- `feat/full-multilingual-rtl`
- `feat/github-connection-ui-sidebar-polish`
- `feat/github-repository-browser`
- `feat/global-marketing-site-20261123`
- `feat/gpt-oss-agentic-search-form-drafts-20261118`
- `feat/image-chat-history-link-20261121`
- `feat/image-d1-bookmark-readonly-20261121`
- `feat/image-jobs-generation-editing`
- `feat/image-production-readiness-audit-20261121`
- `feat/initialize-production-billing-shadow-schema-20261120`
- `feat/isolated-browser-agent-staging-20261119`
- `feat/isolated-customer-billing-sandbox-worker-20261119`
- `feat/local-docx-reading-20261109`
- `feat/manual-private-chat-backup-github-release-gates-20261123`
- `feat/midtrans-merchant-pricing-evidence-20261117`
- `feat/midtrans-order-state-machine-20261113`
- `feat/model-picker-luna-terra-sol-20261119`
- `feat/offline-bor-ai-credit-cost-validation-20261117`
- `feat/p0-atomic-turn-journal-offline-20261123`
- `feat/p0-image-schema-separated-safe-release-20261122`
- `feat/p0-independent-do-chat-journal-20261122`
- `feat/p0-independent-do-replay-staging-drill-20261122`
- `feat/p0-private-d1-to-r2-backup-staging-20261123`
- `feat/p0-real-d1-schema-offline-journal-replay-20261123`
- `feat/p0-real-d1-schema-replay-on-main-20261123`
- `feat/paddle-live-readiness-20261125`
- `feat/paddle-sandbox-isolated-20261125`
- `feat/plan-tier-server-gates-20261117`
- `feat/plugin-hub-replace-integrations-20261119`
- `feat/private-backup-instance-receipt-audit-20261123`
- `feat/private-vpc-binding-failclosed`
- `feat/professional-workspace-ui`
- `feat/provider-neutral-search-adapters-20261109`
- `feat/provision-private-egress-vpc-service`
- `feat/research-bounded-retries`
- `feat/research-result-diversity-20261109`
- `feat/search-provider-circuit-breaker`
- `feat/separate-advanced-chat-quota`
- `feat/shared-search-provider-budget`
- `feat/stage3-provider-usage-journal-20261117`
- `feat/stage3-real-d1-adapters-20261117`
- `feat/stage3-sandbox-dispatch-proposal-20261117`
- `feat/stage3-usage-journal-isolated-20261117`
- `feat/staging-callback-diagnostics-audit-20261119`
- `feat/staging-report-safe-ci-log-20261119`
- `feat/strict-offline-provider-metering-20261119`
- `feat/synthetic-d1-export-recovery-drill-20261123`
- `feat/tavily-extract-adapter-20261113`
- `feat/tavily-l10n-navigation-unified-upload-20261118`
- `feat/tavily-search-adapter-20261109`
- `feat/text-provider-failover`
- `feat/true-image-vision-20261119`
- `feat/vision-grounding-model-quality-20261119`
- `feat/web-search-page-retrieval`
- `feat/workspace-redesign-20261118`

### feature (3)

- `feature/bor-ai-intelligent-search-v3-20261129`
- `feature/bor-ai-voice`
- `feature/web-search-v2`

### fix (126)

- `fix/156-api-envelope-pagination`
- `fix/156-audit-coverage-credentials`
- `fix/156-cloudflare-audit-envelopes`
- `fix/156-optional-onramp-scope`
- `fix/156-redact-sensitive-link-metadata`
- `fix/156-tunnel-inventory-pagination`
- `fix/ai-provider-quota-status-no-spend-20261123`
- `fix/authenticated-egress-probe-startup`
- `fix/billing-shadow-explicit-dispatch-consent-20261123`
- `fix/billing-shadow-four-d1-metadata-gate-20261123`
- `fix/billing-shadow-origin-and-header-guard-20261119`
- `fix/billing-shadow-production-account-id-20261120`
- `fix/billing-staging-callback-safe-diagnostics-20261119`
- `fix/bor-ai-account-recovery-20261128`
- `fix/bor-ai-answer-quality-20261126`
- `fix/bor-ai-confidentiality-20261118`
- `fix/bor-ai-luna-current-main-20261128`
- `fix/bor-ai-plugin-routing-20261201`
- `fix/bor-ai-production-source-sync-20261128`
- `fix/bor-ai-public-policy-links-20261128`
- `fix/bor-voice-production-readiness-source-20261127`
- `fix/brave-trim-worker-secret`
- `fix/chat-gpt-oss-empty-output-recovery-20261119`
- `fix/chat-journal-d1-message-receipt-20261123`
- `fix/chat-read-bor-ai-public-pages`
- `fix/chat-recovery-atomic-admission-20261122`
- `fix/chat-release-readiness`
- `fix/cloudflare-active-reader-audit-order-20261121`
- `fix/cloudflare-gateway-paginated-audit-20261118`
- `fix/cloudflare-media-release-readiness-20261121`
- `fix/confidentiality-pretext-20261118`
- `fix/d1-export-nested-signed-url-20261123`
- `fix/d1-export-poll-format-required-20261123`
- `fix/deep-health-readiness-check-20261109`
- `fix/docx-source-shadowing-20261113`
- `fix/duitku-pinned-d1-20261119`
- `fix/duitku-safe-provider-diagnostics-20261119`
- `fix/duitku-staging-callback-extra-fields-20261119`
- `fix/duitku-workers-safe-manual-redirects-20261119`
- `fix/egress-asset-api-preflight`
- `fix/egress-denial-contract-integration`
- `fix/egress-probe-readiness-and-reasons`
- `fix/egress-secret-safe-runtime-proof`
- `fix/egress-styled-api-diagnostics`
- `fix/egress-vpc-authorized-credential`
- `fix/encrypted-tunnel-yaml-indentation`
- `fix/english-tools-and-simple-modes-20261119`
- `fix/gateway-candidate-quality-floor`
- `fix/github-aes-gcm-error-diagnostics-20261107`
- `fix/github-api-user-agent-20261107`
- `fix/github-installation-id-validation`
- `fix/github-oauth-callback-diagnostics`
- `fix/github-oauth-callback-stage-diagnostics-20261107`
- `fix/github-oauth-diagnostics`
- `fix/github-oauth-diagnostics-20261107`
- `fix/github-oauth-diagnostics-clean`
- `fix/github-oauth-outer-dispatch-diagnostics-20261107`
- `fix/github-oauth-profile-diagnostics`
- `fix/github-oauth-visible-diagnostics-20261107`
- `fix/github-token-encryption-diagnostics-20261107`
- `fix/github-token-encryption-encoding`
- `fix/image-d1-workflow-yaml-20261121`
- `fix/image-gallery-missing-schema-20261121`
- `fix/image-ocr-stall-20261119`
- `fix/image-paid-release-explicit-resource-preflight-20261122`
- `fix/image-pilot-ambiguous-billing-hold-20261121`
- `fix/image-pilot-durable-meter-20261121`
- `fix/image-retention-paused-pilot-20261122`
- `fix/isolate-synthetic-billing-d1-rollback-rebased-20261121`
- `fix/isolate-synthetic-billing-from-primary-d1-20261121`
- `fix/journal-account-deletion-metadata-scrub-20261123`
- `fix/localized-chat-notices`
- `fix/luna-production-recovery`
- `fix/media-upload-local-studio-20261121`
- `fix/mobile-composer-menu-overflow`
- `fix/official-vpc-cli-preflight`
- `fix/openai-image-pilot-spend-guard-20261121`
- `fix/p0-chat-idempotency-reply-pairing-20261122`
- `fix/p0-d1-export-response-shape-cloudflare-docs-20261123`
- `fix/p0-image-migration-postfailure-readonly-20261122`
- `fix/p0-journal-conversation-privacy-erasure-20261122`
- `fix/p0-journal-deletion-replay-idempotency-20261123`
- `fix/p0-journal-real-message-integrity-20261123`
- `fix/p0-journal-replay-completeness-20261122`
- `fix/p0-readonly-audit-image-visibility-20261122`
- `fix/p0-readonly-production-audit-trigger-20261122`
- `fix/pdf-upload-stream-cap-20261109`
- `fix/preserve-active-tavily-reader-release-20261121`
- `fix/private-backup-erred-instance-diagnostics-20261123`
- `fix/private-backup-export-http-status-categories-20261123`
- `fix/private-backup-predeploy-secrets-20261123`
- `fix/probe-startup-500-diagnostics`
- `fix/production-luna-preserve-reader-20261123`
- `fix/readonly-production-reader-drift-audit-20261123`
- `fix/remove-blocking-vpc-binding-20261113`
- `fix/research-provider-secret-readiness`
- `fix/research-response-stream-bounds`
- `fix/safe-egress-deploy-diagnostics`
- `fix/safe-workers-ai-provider-diagnostics-20261119`
- `fix/search-query-url-privacy-and-zero-budget-20261121`
- `fix/search-result-candidate-selection`
- `fix/second-backup-workflow-diagnose-readonly-20261123`
- `fix/security-image-hardening-20261122`
- `fix/security-ipv6-compressed-address-validation-20261109`
- `fix/single-promotion-google-client-id`
- `fix/tavily-extract-bounded-stream-20261118`
- `fix/tavily-live-search-diagnostics`
- `fix/tavily-provider-unavailable-diagnostics`
- `fix/tavily-public-url-privacy-gate-20261113`
- `fix/tavily-query-key-validation-20261113`
- `fix/tavily-safe-diagnostics-api-smoke`
- `fix/tavily-safe-search-extract-gate-20261121`
- `fix/tavily-safe-transport-diagnostics`
- `fix/tavily-worker-transport-hardening`
- `fix/text-inference-spend-cap`
- `fix/ui-refresh-frontend-tests`
- `fix/ui-refresh-tests`
- `fix/verified-link-reader-total-deadline-20261123`
- `fix/vision-output-normalization-20261119`
- `fix/vision-provider-failure-classification-20261119`
- `fix/vpc-create-diagnostic`
- `fix/vpc-provision-cli-list`
- `fix/worker-fetch-redirect-runtime-20261123`
- `fix/worker-secret-readiness-diagnostic`
- `fix/workers-ai-daily-allocation`
- `fix/workers-fetch-redirect-mode`

### integration (1)

- `integration/bor-ai-v3-recovery-20261201`

### ops (18)

- `ops/audit-brave-worker-secret`
- `ops/enable-shared-search-budget`
- `ops/image-d1-bookmark-readonly-audit-20261121`
- `ops/image-infra-d1-r2-readonly-diagnostics-20261121`
- `ops/image-only-d1-manual-release-gate-20261121`
- `ops/image-only-d1-migration-list-rebased-20261121`
- `ops/image-only-d1-migration-plan-20261121`
- `ops/image-only-d1-migration-preflight-20261121`
- `ops/image-r2-separate-readonly-token-20261121`
- `ops/manual-global-public-core-liveness-20261123`
- `ops/one-shot-bor-chat-recovery-d1-staging-20261123`
- `ops/one-time-tavily-live-smoke`
- `ops/stage3-authenticated-worker-proof-01`
- `ops/stage3-worker-sandbox-proof-01`
- `ops/stage3-workers-ai-metering-01`
- `ops/stage3-workers-ai-settlement-01`
- `ops/verify-production-worker-traffic`
- `ops/verify-release-sha-and-vpc-bindings`

### qa (1)

- `qa/pages-live-417-20261123`

### recovery (1)

- `recovery/bor-ai-v3-working`

### refactor (1)

- `refactor/railway-reader-isolated-20261201`

### release (10)

- `release/bor-ai-v3-integrated-20261130`
- `release/isolated-do-journal-staging-20261123`
- `release/local-media-lab-20261118`
- `release/one-shot-isolated-backup-worker-20261123`
- `release/openai-web-search-v2-luna`
- `release/p0-atomic-do-closed-staging-drill-20261123`
- `release/retire-one-shot-backup-audit-20261123`
- `release/synthetic-d1-drill-single-approved-run-20261123`
- `release/verify-and-retire-isolated-backup-dispatch-20261123`
- `release/workspace-ui-20261118`

### review (3)

- `review/active-binding-preflight-20261201`
- `review/bor-ai-voice-isolated`
- `review/bor-ai-voice-staging-v27`

### root (8)

- `fix-production-ui-boot-20261119`
- `main`
- `paddle-website-policies`
- `profile-username-avatar-20261119`
- `profile-username-avatar-main-20261119`
- `remove-my-images-email-menu-20261119`
- `revert-broken-appjs`
- `show-profile-email-20261119`

### safety (5)

- `safety/backup-deploy-candidate-dryrun-20261123`
- `safety/backup-third-export-lock-version-audit-20261123`
- `safety/bor-ai-v3-staging-preflight-20261130`
- `safety/chat-continuity-forward-recovery-20261122`
- `safety/d1-recovery-ack-gate-20261122`

### security (31)

- `security/156-hosted-proof-evidence`
- `security/156-node-egress-prototype-main-review`
- `security/156-node-egress-prototype-review`
- `security/156-render-free-blueprint`
- `security/billing-metering-zero-usage-fail-closed-20261120`
- `security/billing-shadow-per-account-rate-limit-20261120`
- `security/block-synthetic-billing-prod-migrations-20261120`
- `security/ci-pin-actions-runner`
- `security/cloudflare-vpc-readonly-audit`
- `security/d1-write-token-readonly-probe-20261123`
- `security/dns-only-rebinding-audit`
- `security/encrypted-tunnel-token-handoff`
- `security/evaluation-evidence-integrity`
- `security/extended-egress-and-privacy-audit`
- `security/fail-closed-link-reader`
- `security/harden-document-context-and-quotas`
- `security/hosted-proof-negative-fixtures`
- `security/image-d1-dedicated-write-token-20261122`
- `security/link-reader-special-ip-ranges-20261109`
- `security/private-chat-backup-r2-provision-manual-20261123`
- `security/rate-limit-google-auth`
- `security/read-only-private-backup-bucket-audit-20261123`
- `security/reject-first-party-host-trailing-dot-bypass-20261121`
- `security/require-signed-evidence-unblinding`
- `security/review-results-and-secret-ignore`
- `security/signed-evaluation-evidence`
- `security/signed-evaluation-evidence-main`
- `security/strengthen-untrusted-context-policy`
- `security/tavily-explicit-spend-cap-20261113`
- `security/tavily-extract-module-flag-20261125`
- `security/tavily-sensitive-url-path-gate-20261121`

### staging (1)

- `staging/railway-serverless-url-reader`

### test (29)

- `test/156-d1-privacy-cascade`
- `test/156-egress-container-runtime`
- `test/156-live-dns-budget-diagnostics`
- `test/156-peer-ip-mismatch-runtime`
- `test/ai-billing-callsite-inventory-20261117`
- `test/all-localized-memory-notices`
- `test/billing-shadow-candidate-dry-run-before-d1-20261123`
- `test/billing-shadow-d1-binding-preflight-20261120`
- `test/billing-shadow-three-db-isolation-20261119`
- `test/billing-shadow-worker-real-session-offline-20261120`
- `test/bor-ai-margin-stress-no-live-20261117`
- `test/duitku-live-callback-replay-audit-20261119`
- `test/e2e-cloudflare-ci-only-20261125`
- `test/e2e-confidentiality-ai-call-sync-20261121`
- `test/free-tier-cost-exposure-20261117`
- `test/full-schema-post-checkpoint-synthetic-recovery-20261123`
- `test/image-chat-history-end-to-end-20261121`
- `test/image-isolated-d1-migration-plan-20261121`
- `test/media-upload-ready-before-browser-input-20261122`
- `test/one-shot-tavily-extract-20261113`
- `test/p0-full-schema-synthetic-sqlite-recovery-20261123`
- `test/synthetic-chat-journal-d1-recovery`
- `test/tavily-chat-research-context-20261113`
- `test/tavily-failure-matrix-20261113`
- `test/tavily-http-chat-privacy-gates-20261113`
- `test/tavily-http-provider-failure-20261113`
- `test/tavily-quota-failure-guards-20261113`
- `test/url-reader-production-off-guard-20261113`
- `test/zero-additional-budget-provider-outage-20261123`

### ui (1)

- `ui/compact-plugin-catalog-brand-logos-20261119`
