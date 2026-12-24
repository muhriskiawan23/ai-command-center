-- Dedicated disposable Midtrans database only; never migrate BOR production or DANA.
-- Isolated synthetic credit tables for Midtrans Sandbox.
CREATE TABLE IF NOT EXISTS credit_accounts (
  user_id TEXT PRIMARY KEY,
  balance_microcredits INTEGER NOT NULL CHECK (balance_microcredits >= 0),
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS credit_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  delta_microcredits INTEGER NOT NULL,
  reason TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, reason, reference_id)
);
-- REVIEW-ONLY: not in migrations/. Requires prior credit ledger migration and D1 concurrency tests.
-- All IDR values are whole rupiah, all credit grants integer microcredits.
CREATE TABLE IF NOT EXISTS payment_orders (
  order_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  environment TEXT NOT NULL CHECK(environment = 'sandbox'),
  currency TEXT NOT NULL DEFAULT 'IDR' CHECK(currency = 'IDR'),
  amount_idr INTEGER NOT NULL CHECK(amount_idr > 0 AND amount_idr <= 9007199254740991),
  grant_microcredits INTEGER NOT NULL CHECK(grant_microcredits > 0 AND grant_microcredits <= 9007199254740991),
  state TEXT NOT NULL DEFAULT 'created' CHECK(state IN ('created','pending','paid_unfulfilled','fulfilled','failed','expired','cancelled','refunded','disputed')),
  provider_transaction_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- Sandbox-only checkout recovery. The authenticated operator can recover a saved
-- Snap link. An in-flight attempt has a bounded lease to avoid parallel issuance.
CREATE TABLE IF NOT EXISTS sandbox_checkout_receipts (
  order_id TEXT PRIMARY KEY REFERENCES payment_orders(order_id),
  attempt_id TEXT NOT NULL,
  retry_at INTEGER NOT NULL,
  redirect_url TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_orders_provider_tx ON payment_orders(environment,provider_transaction_id) WHERE provider_transaction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payment_orders_user ON payment_orders(user_id,created_at DESC);
-- Only a verified server-side handler may mark an order paid_unfulfilled.
-- This trigger grants exactly once as part of the single UPDATE to fulfilled.
CREATE TRIGGER IF NOT EXISTS trg_payment_order_fulfill
BEFORE UPDATE OF state ON payment_orders
WHEN NEW.state = 'fulfilled' AND OLD.state = 'paid_unfulfilled'
BEGIN
  INSERT INTO credit_accounts (user_id,balance_microcredits,updated_at)
    VALUES (OLD.user_id,0,NEW.updated_at) ON CONFLICT(user_id) DO NOTHING;
  UPDATE credit_accounts SET
    balance_microcredits = balance_microcredits + OLD.grant_microcredits,
    updated_at = NEW.updated_at
    WHERE user_id = OLD.user_id
      AND balance_microcredits <= 9007199254740991 - OLD.grant_microcredits;
  SELECT RAISE(ABORT,'payment_grant_account_missing_or_overflow') WHERE changes() != 1;
  INSERT INTO credit_ledger (id,user_id,delta_microcredits,reason,reference_id,created_at)
    VALUES ('payment:' || OLD.order_id,OLD.user_id,OLD.grant_microcredits,'payment_grant',OLD.order_id,NEW.updated_at);
END;
-- No direct state mutation to fulfilled except the paid_unfulfilled transition.
CREATE TRIGGER IF NOT EXISTS trg_payment_order_fulfill_guard
BEFORE UPDATE OF state ON payment_orders
WHEN NEW.state = 'fulfilled' AND OLD.state != 'paid_unfulfilled'
BEGIN SELECT RAISE(ABORT,'payment_fulfillment_transition_invalid'); END;
CREATE TRIGGER IF NOT EXISTS trg_payment_order_identity_guard
BEFORE UPDATE ON payment_orders
WHEN NEW.order_id != OLD.order_id OR NEW.user_id != OLD.user_id OR
 NEW.sku != OLD.sku OR NEW.amount_idr != OLD.amount_idr OR
 NEW.currency != OLD.currency OR NEW.environment != OLD.environment OR
 NEW.grant_microcredits != OLD.grant_microcredits OR NEW.created_at != OLD.created_at
BEGIN SELECT RAISE(ABORT,'payment_order_identity_immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_payment_order_no_delete
BEFORE DELETE ON payment_orders BEGIN SELECT RAISE(ABORT,'payment_order_delete_forbidden'); END;
-- Prevent re-fulfillment or retroactive transitions. Refund/dispute workflows require separate reversal ledger.
CREATE TRIGGER IF NOT EXISTS trg_payment_order_state_guard
BEFORE UPDATE OF state ON payment_orders
WHEN (OLD.state = 'fulfilled' AND NEW.state NOT IN ('fulfilled','refunded','disputed'))
 OR (OLD.state IN ('refunded','disputed','failed','expired','cancelled') AND NEW.state != OLD.state)
 OR (OLD.state = 'paid_unfulfilled' AND NEW.state NOT IN ('paid_unfulfilled','fulfilled','refunded','disputed'))
 OR (OLD.state = 'created' AND NEW.state NOT IN ('created','pending','paid_unfulfilled','failed','expired','cancelled'))
 OR (OLD.state = 'pending' AND NEW.state NOT IN ('pending','paid_unfulfilled','failed','expired','cancelled'))
BEGIN SELECT RAISE(ABORT,'payment_order_state_invalid'); END;

-- Never permit pre-paid or fulfilled orders to be inserted directly.
CREATE TRIGGER IF NOT EXISTS trg_payment_order_insert_guard
BEFORE INSERT ON payment_orders
WHEN NEW.state != 'created' OR NEW.provider_transaction_id IS NOT NULL
BEGIN SELECT RAISE(ABORT,'payment_order_must_start_unpaid'); END;
-- Once a provider transaction ID is bound, it cannot be replaced or cleared.
CREATE TRIGGER IF NOT EXISTS trg_payment_order_provider_identity_guard
BEFORE UPDATE OF provider_transaction_id ON payment_orders
WHEN OLD.provider_transaction_id IS NOT NULL AND
 (NEW.provider_transaction_id IS NULL OR NEW.provider_transaction_id != OLD.provider_transaction_id)
BEGIN SELECT RAISE(ABORT,'payment_provider_transaction_immutable'); END;

-- A paid or fulfilled order must retain a nonempty provider transaction identity.
-- This is an integrity constraint, not proof of provider authentication.
CREATE TRIGGER IF NOT EXISTS trg_payment_order_paid_identity_required
BEFORE UPDATE ON payment_orders
WHEN NEW.state IN ('paid_unfulfilled','fulfilled')
 AND (NEW.provider_transaction_id IS NULL OR length(trim(NEW.provider_transaction_id)) = 0)
BEGIN SELECT RAISE(ABORT,'payment_provider_transaction_required'); END;
-- Sandbox review only. Apply to a disposable database after payment-orders-review.sql.
-- Insert only independently verified full reversals. Partial and mixed cases need review.
CREATE TABLE IF NOT EXISTS sandbox_payment_reversals (
  order_id TEXT PRIMARY KEY REFERENCES payment_orders(order_id),
  provider_transaction_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('refund','chargeback')),
  amount_idr INTEGER NOT NULL CHECK (amount_idr > 0),
  created_at INTEGER NOT NULL,
  outcome TEXT NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending','reversed','review_required'))
);

CREATE TRIGGER IF NOT EXISTS sandbox_reversal_apply
AFTER INSERT ON sandbox_payment_reversals
BEGIN
  SELECT RAISE(ABORT,'sandbox_reversal_mismatch')
  WHERE NEW.outcome <> 'pending' OR NOT EXISTS (
    SELECT 1 FROM payment_orders p
    WHERE p.order_id=NEW.order_id AND p.environment='sandbox'
      AND p.state='fulfilled' AND p.provider_transaction_id=NEW.provider_transaction_id
      AND p.amount_idr=NEW.amount_idr
  );
  UPDATE credit_accounts SET
    balance_microcredits=balance_microcredits-(
      SELECT grant_microcredits FROM payment_orders WHERE order_id=NEW.order_id
    ),
    updated_at=MAX(updated_at,NEW.created_at)
  WHERE user_id=(SELECT user_id FROM payment_orders WHERE order_id=NEW.order_id)
    AND balance_microcredits>=(SELECT grant_microcredits FROM payment_orders WHERE order_id=NEW.order_id);
  UPDATE sandbox_payment_reversals
    SET outcome=CASE WHEN changes()=1 THEN 'reversed' ELSE 'review_required' END
  WHERE order_id=NEW.order_id;
  INSERT INTO credit_ledger (id,user_id,delta_microcredits,reason,reference_id,created_at)
  SELECT 'reversal:'||p.order_id,p.user_id,-p.grant_microcredits,'payment_reversal',p.order_id,NEW.created_at
  FROM payment_orders p JOIN sandbox_payment_reversals r ON r.order_id=p.order_id
  WHERE p.order_id=NEW.order_id AND r.outcome='reversed';
  UPDATE payment_orders SET
    state=CASE WHEN NEW.kind='refund' THEN 'refunded' ELSE 'disputed' END,
    updated_at=MAX(updated_at,NEW.created_at)
  WHERE order_id=NEW.order_id;
END;

-- Review markers contain no webhook body, customer data, or credentials.
CREATE TABLE IF NOT EXISTS sandbox_payment_reversal_reviews (
  order_id TEXT NOT NULL REFERENCES payment_orders(order_id),
  provider_status TEXT NOT NULL CHECK (provider_status IN ('refund','partial_refund','chargeback','partial_chargeback')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (order_id, provider_status)
);

-- A direct UPDATE must never claim a sandbox refund/dispute with no recorded
-- reversal decision. The reversal insert trigger changes the order only after
-- updating its outcome and (for a successful reversal) the credit ledger.
-- Historical terminal states are unchanged; this guard affects new transitions.
CREATE TRIGGER IF NOT EXISTS sandbox_reversal_state_guard
BEFORE UPDATE OF state ON payment_orders
WHEN OLD.environment='sandbox' AND NEW.state!=OLD.state
  AND NEW.state IN ('refunded','disputed')
BEGIN
  SELECT RAISE(ABORT,'sandbox_reversal_evidence_required')
  WHERE OLD.state!='fulfilled'
    OR NOT EXISTS (
      SELECT 1 FROM sandbox_payment_reversals r
      WHERE r.order_id=OLD.order_id
        AND r.provider_transaction_id=OLD.provider_transaction_id
        AND r.amount_idr=OLD.amount_idr
        AND r.kind=CASE WHEN NEW.state='refunded' THEN 'refund' ELSE 'chargeback' END
        AND r.outcome IN ('reversed','review_required')
    );
END;

-- Reversal evidence must be immutable after a decision. The insert trigger
-- has one legitimate internal transition from pending to reversed or
-- review_required; no other in-place update is permitted.
CREATE TRIGGER IF NOT EXISTS sandbox_reversal_no_rewrite
BEFORE UPDATE ON sandbox_payment_reversals
WHEN OLD.outcome!='pending'
  OR NEW.outcome NOT IN ('reversed','review_required')
  OR NEW.order_id!=OLD.order_id
  OR NEW.provider_transaction_id!=OLD.provider_transaction_id
  OR NEW.kind!=OLD.kind
  OR NEW.amount_idr!=OLD.amount_idr
  OR NEW.created_at!=OLD.created_at
BEGIN SELECT RAISE(ABORT,'sandbox_reversal_append_only'); END;

CREATE TRIGGER IF NOT EXISTS sandbox_reversal_no_delete
BEFORE DELETE ON sandbox_payment_reversals
BEGIN SELECT RAISE(ABORT,'sandbox_reversal_delete_forbidden'); END;

-- Exception markers are historical, privacy-minimal operator evidence.
-- Only INSERT OR IGNORE is allowed; cleanup requires a separately approved
-- retention/migration process, never ad hoc mutation of financial history.
CREATE TRIGGER IF NOT EXISTS sandbox_reversal_review_no_update
BEFORE UPDATE ON sandbox_payment_reversal_reviews
BEGIN SELECT RAISE(ABORT,'sandbox_reversal_review_append_only'); END;

CREATE TRIGGER IF NOT EXISTS sandbox_reversal_review_no_delete
BEFORE DELETE ON sandbox_payment_reversal_reviews
BEGIN SELECT RAISE(ABORT,'sandbox_reversal_review_delete_forbidden'); END;
CREATE TABLE bor_midtrans_sandbox_identity (id INTEGER PRIMARY KEY CHECK(id=1), service TEXT NOT NULL CHECK(service='bor-midtrans-sandbox-v1'), schema_version INTEGER NOT NULL CHECK(schema_version=1));
INSERT INTO bor_midtrans_sandbox_identity VALUES(1,'bor-midtrans-sandbox-v1',1);
