-- Additive staging-only encrypted checkout URL cache. The invoice owns the link.
CREATE TABLE IF NOT EXISTS doku_sandbox_checkout_link (
 invoice_id TEXT PRIMARY KEY REFERENCES doku_sandbox_orders(invoice_id),
 sealed TEXT NOT NULL
);
