-- Isolated DANA sandbox only; not applied remotely. Existing conflicting invoices fail index creation for manual review.
CREATE UNIQUE INDEX dana_one_dispatched_attempt_per_invoice ON dana_sandbox_attempts(invoice_id) WHERE state IN ('dispatched','uncertain','reference_bound');
