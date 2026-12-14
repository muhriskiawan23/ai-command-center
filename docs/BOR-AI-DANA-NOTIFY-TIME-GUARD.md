# Signed DANA notification time ordering

Conservative sandbox guard: signed createdTime <= finishedTime <= signed X-TIMESTAMP; impossible dates still denied. This is an internal safety policy, not a claim that DANA specifies this additional ordering check. Verify compatibility using real provider fixtures before release. Independent RSA synthetic test: Node 22.16.0, 6/6 passed; exact source/test Git blobs verified. Existing full regression, hosted execution, callback acknowledgment, provider UAT, settlement and independent review remain open. No provider calls or deployment.
