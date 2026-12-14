-- Isolated sandbox review evidence, never commercial refund confirmation.
CREATE TABLE dana_sandbox_refund_observations (
 invoice_id TEXT PRIMARY KEY REFERENCES dana_sandbox_refund_claims(invoice_id),
 merchant_id TEXT NOT NULL, partner_refund_no TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('refund_response_candidate','pending_review','review_required')),
 provider_refund_no TEXT,
 refunded_at INTEGER,
 observed_at INTEGER NOT NULL CHECK(typeof(observed_at)='integer' AND observed_at>=0),
 UNIQUE(merchant_id,provider_refund_no),
 CHECK((state='refund_response_candidate' AND provider_refund_no IS NOT NULL AND length(provider_refund_no) BETWEEN 1 AND 64 AND provider_refund_no NOT GLOB '*[^A-Za-z0-9._-]*' AND typeof(refunded_at)='integer' AND refunded_at<=observed_at) OR (state<>'refund_response_candidate' AND provider_refund_no IS NULL AND refunded_at IS NULL))
);
CREATE TRIGGER dana_refund_observation_guard BEFORE INSERT ON dana_sandbox_refund_observations
WHEN EXISTS(SELECT 1 FROM dana_sandbox_refund_observations o WHERE o.invoice_id=NEW.invoice_id OR (o.merchant_id=NEW.merchant_id AND o.provider_refund_no=NEW.provider_refund_no)) OR NOT EXISTS (
 SELECT 1 FROM dana_sandbox_refund_claims c JOIN dana_sandbox_notify_queries q ON q.attempt_id=c.attempt_id
 WHERE c.invoice_id=NEW.invoice_id AND c.merchant_id=NEW.merchant_id AND c.partner_refund_no=NEW.partner_refund_no AND NEW.observed_at>=c.claimed_at
 AND (NEW.state<>'refund_response_candidate' OR (NEW.refunded_at>=c.claimed_at-999 AND NEW.refunded_at>=q.paid_at_ms-999 AND NEW.provider_refund_no<>c.provider_reference AND NEW.provider_refund_no<>c.attempt_id))
)
BEGIN SELECT RAISE(ABORT,'refund observation scope invalid'); END;
CREATE TRIGGER dana_refund_observation_no_update BEFORE UPDATE ON dana_sandbox_refund_observations
BEGIN SELECT RAISE(ABORT,'refund observation immutable'); END;
CREATE TRIGGER dana_refund_observation_no_delete BEFORE DELETE ON dana_sandbox_refund_observations
BEGIN SELECT RAISE(ABORT,'refund observation retained'); END;
