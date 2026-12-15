-- Existing jobs keep their image wallet reserve/refund behavior.
ALTER TABLE image_jobs ADD COLUMN credit_source TEXT NOT NULL DEFAULT 'image_wallet'
  CHECK (credit_source IN ('image_wallet','commercial'));
CREATE TRIGGER image_credit_source_immutable BEFORE UPDATE OF credit_source ON image_jobs
WHEN NEW.credit_source<>OLD.credit_source BEGIN
  SELECT RAISE(ABORT,'image credit source immutable');
END;
DROP TRIGGER image_reserve;
CREATE TRIGGER image_reserve BEFORE INSERT ON image_jobs
WHEN NEW.credit_source='image_wallet' BEGIN
  SELECT CASE WHEN COALESCE((SELECT balance FROM image_wallets WHERE user_id=NEW.user_id),0) < NEW.credits
    THEN RAISE(ABORT,'image_insufficient_credits') END;
END;
DROP TRIGGER image_reserve_debit;
CREATE TRIGGER image_reserve_debit AFTER INSERT ON image_jobs
WHEN NEW.credit_source='image_wallet' BEGIN
  UPDATE image_wallets SET balance=balance-NEW.credits, updated_at=NEW.created_at WHERE user_id=NEW.user_id;
  INSERT INTO image_credit_ledger(user_id,job_id,event,delta,created_at)
    VALUES(NEW.user_id,NEW.id,'reserve',-NEW.credits,NEW.created_at);
END;
DROP TRIGGER image_refund;
CREATE TRIGGER image_refund AFTER UPDATE OF status ON image_jobs
WHEN NEW.credit_source='image_wallet' AND NEW.status='failed' AND OLD.status IN ('queued','processing') BEGIN
  UPDATE image_wallets SET balance=balance+NEW.credits, updated_at=NEW.updated_at WHERE user_id=NEW.user_id;
  INSERT INTO image_credit_ledger(user_id,job_id,event,delta,created_at)
    VALUES(NEW.user_id,NEW.id,'refund',NEW.credits,NEW.updated_at);
END;
