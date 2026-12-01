# Plugin routing QA — 2026-12-01

Base: release/bor-ai-v3-integrated-20261130 at 33a4ebe5d4da78e460dd0acb61bf0e8eb2ad0041.
Candidate source adds Indonesian repository intent, disambiguates homework PR, and validates strict read-tool arguments before the OAuth connection lookup.

Local Node 22.16.0: syntax checks for both candidate modules passed. Two new runtime admission tests passed, zero failed/skipped. The runtime and request guard copies independently matched Git blob hashes 2d970eefc2b4f1d447a1419685931c2050f69fd1 and 9d77caad26cc0ef797dd7f6ae03e71a57becd028. The two new test bodies were copied from the additions committed in 3e7450c7f60c9263a2448bbb3ac734301830649b; OAuth, metering and quota dependencies were replaced with local throwing stubs. Six malformed requests were rejected with zero database lookups, and four bilingual intent assertions passed. This does not test live OAuth, successful repository reads, provider billing, full integration, or browser behavior.

Production v698 remains untouched. No deployment, provider calls, credentials, or CI execution in this work. Full regression and isolated staging validation remain required before promotion; earlier clone DNS limitation remains unresolved. This branch is not a release approval.
