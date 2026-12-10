# Native local D1 settlement QA

The runner scripts/dana-native-settlement-qa.mjs creates a fresh, ephemeral Miniflare D1 binding with a random ID, no production configuration or credentials. It exercises all 14 SQL files, negative margin admission, D1 batch rollback, concurrent identical posting, refund freeze and balanced synthetic correction. It does not contact DANA, deploy Workers, or use remote D1. Do not use production configuration.

Node 22.16.0: 57/57 focused existing tests passed again. All 14 prerequisite SQL Git blobs matched parent 3b2a3534. Script syntax and SQLite schema splitter preflight passed, with the same schema and initial table rows after comment normalization. Runner blob d3102befc4b3f33349a247b19d56a7698c30c5bd. Native execution is NOT RUN: Miniflare unavailable (ERR_MODULE_NOT_FOUND); npm registry lookup failed EAI_AGAIN. To run in an isolated Codespace with network access, install Miniflare 4 locally without saving dependencies or lockfile, record resolved package version, then invoke the runner:
```sh
npm install --no-save --package-lock=false miniflare@4
npm ls miniflare
node scripts/dana-native-settlement-qa.mjs
```
Record exact commit and complete output. The explicit --preflight-only mode is NOT native proof. No full repo, hosted D1 or commercial evidence. G10 HOLD.
