import {calculateProviderCostMicroUsd} from './credit-metering.js';
import {createCommercialSubscriptionReader} from './doku-commercial-read.js';

// Isolated candidate. Deploy the additive schema through verified backup/rehearsal,
// not through a request handler. Never connect a sandbox ledger to production.
export const DOKU_PARTIAL_SETTLEMENT_SQL=`
CREATE TABLE doku_credit_measured_amount (
 operation_id TEXT PRIMARY KEY REFERENCES doku_credit_reservation(operation_id),
 receipt_id TEXT NOT NULL UNIQUE,
 credits INTEGER NOT NULL CHECK(credits>0)
) STRICT;
CREATE TRIGGER doku_measured_amount_guard BEFORE INSERT ON doku_credit_measured_amount BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM doku_credit_reservation r WHERE r.operation_id=NEW.operation_id AND NEW.credits<=r.credits AND NOT EXISTS(SELECT 1 FROM doku_credit_resolution x WHERE x.operation_id=r.operation_id)) THEN RAISE(ABORT,'invalid measured amount') END;
END;
CREATE TRIGGER doku_measured_amount_no_update BEFORE UPDATE ON doku_credit_measured_amount BEGIN SELECT RAISE(ABORT,'immutable measured amount'); END;
CREATE TRIGGER doku_measured_amount_no_delete BEFORE DELETE ON doku_credit_measured_amount BEGIN SELECT RAISE(ABORT,'immutable measured amount'); END;
DROP TRIGGER doku_usage_guard;
CREATE TRIGGER doku_usage_guard BEFORE INSERT ON doku_credit_usage BEGIN
 SELECT CASE WHEN NOT EXISTS(
 SELECT 1 FROM doku_credit_reservation r JOIN doku_credit_resolution x USING(operation_id)
 JOIN doku_subscription_term t ON t.invoice_id=r.invoice_id AND t.account_id=r.account_id
 LEFT JOIN doku_credit_measured_amount a USING(operation_id)
 WHERE r.operation_id=NEW.operation_id AND r.invoice_id=NEW.invoice_id AND r.account_id=NEW.account_id
 AND COALESCE(a.credits,r.credits)=NEW.credits AND x.outcome='settled' AND x.resolved_at_ms=NEW.used_at_ms
 AND NEW.used_at_ms>=t.starts_at_ms AND NEW.used_at_ms<t.expires_at_ms
 AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=t.invoice_id)
 AND NOT EXISTS(SELECT 1 FROM doku_subscription_transition z WHERE z.old_invoice_id=t.invoice_id AND z.effective_at_ms<=r.reserved_at_ms)
 ) THEN RAISE(ABORT,'verified active reservation required') END;
END;
DROP TRIGGER doku_resolution_settle;
CREATE TRIGGER doku_resolution_settle AFTER INSERT ON doku_credit_resolution WHEN NEW.outcome='settled' BEGIN
 INSERT INTO doku_credit_usage(operation_id,invoice_id,account_id,credits,used_at_ms)
 SELECT r.operation_id,r.invoice_id,r.account_id,COALESCE(a.credits,r.credits),NEW.resolved_at_ms FROM doku_credit_reservation r LEFT JOIN doku_credit_measured_amount a USING(operation_id) WHERE r.operation_id=NEW.operation_id;
END;`;

const int=(n,min=0)=>Number.isSafeInteger(n)&&n>=min;
const accountValid=id=>typeof id==='string'&&/^\d{6,255}$/.test(id);
const creditsFor=(inputTokens,outputTokens,rates)=>{
 const cost=calculateProviderCostMicroUsd({inputTokens,outputTokens,inputRateMicroUsdPerMillion:rates[0],outputRateMicroUsdPerMillion:rates[1]});
 const amount=(cost+999n)/1000n; // 1 credit = USD 0.001 of model cost
 if(amount>BigInt(Number.MAX_SAFE_INTEGER))throw Error('meter limit');
 return Math.max(1,Number(amount));
};
export const DOKU_AUTOMATION_LIMITS=Object.freeze({free:1,basic:5,pro:10});
export async function readDokuAutomationLimit({db,accountId,attested=false,clock=Date.now}){
 if(!accountValid(accountId))throw Error('invalid account');
 const read=createCommercialSubscriptionReader({db,attested,clock});
 const subscription=await read(accountId);
 return DOKU_AUTOMATION_LIMITS[subscription?.sku??'free'];
}
export async function createDokuTextMeter({db,accountId,attested=false,clock=Date.now,normalizeReceipt}){
 if(!accountValid(accountId)||typeof normalizeReceipt!=='function'||typeof db?.batch!=='function')throw Error('meter unavailable');
 const read=createCommercialSubscriptionReader({db,attested,clock});
 // Check schema before any provider call; no accidental full-cost debit on old schema.
 const schema=await db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name IN ('doku_credit_measured_amount','doku_measured_amount_guard','doku_usage_guard','doku_resolution_settle')").first();
 if(schema?.n!==4)throw Error('meter schema unavailable');
 if(!await read(accountId))return null;
 return Object.freeze({async reserve({model,payload,inputBound,outputBound,minimumRates}){
  if(typeof model!=='string'||!model||!int(inputBound,1)||!int(outputBound,1)||!Array.isArray(minimumRates)||minimumRates.length!==2||minimumRates.some(r=>typeof r!=='bigint'||r<=0n)||payload?.stream||payload?.tools?.length||!Array.isArray(payload?.messages)||payload.messages.some(m=>typeof m?.content!=='string'||m.tool_calls||m.role==='tool'))throw Error('unsupported metered request');
  const now=clock();if(!int(now))throw Error('invalid clock');
  const quote=creditsFor(inputBound,outputBound,minimumRates),operationId=crypto.randomUUID();
  // Atomic active-term admission; schema guards account, revocation, upgrade and concurrent balance.
  const inserted=await db.prepare(`INSERT INTO doku_credit_reservation(operation_id,invoice_id,account_id,credits,reserved_at_ms)
   SELECT ?,t.invoice_id,t.account_id,?,? FROM doku_subscription_term t WHERE t.account_id=? AND t.starts_at_ms<=? AND t.expires_at_ms>?
   AND NOT EXISTS(SELECT 1 FROM doku_revocation v WHERE v.invoice_id=t.invoice_id)
   AND NOT EXISTS(SELECT 1 FROM doku_subscription_transition z WHERE z.old_invoice_id=t.invoice_id AND z.effective_at_ms<=?)
   AND ?<=(SELECT p.credits FROM doku_verified_purchase p WHERE p.invoice_id=t.invoice_id)
    -COALESCE((SELECT SUM(credits) FROM doku_credit_usage WHERE invoice_id=t.invoice_id),0)
    -COALESCE((SELECT SUM(r.credits) FROM doku_credit_reservation r LEFT JOIN doku_credit_resolution x USING(operation_id) WHERE r.invoice_id=t.invoice_id AND x.operation_id IS NULL),0)
   LIMIT 1`).bind(operationId,quote,now,accountId,now,now,now,quote).run();
  if(inserted?.success!==true)throw Error('reservation unavailable');
  if(inserted.meta?.changes===0)return null;
  if(inserted.meta?.changes!==1)throw Error('reservation not confirmed');
  let dispatched=false,finished=false;
  return Object.freeze({markDispatched(){if(finished||dispatched)throw Error('invalid dispatch');dispatched=true;},
   async releaseUndispatched(){if(dispatched||finished)throw Error('invalid release');finished=true;
    const result=await db.prepare("INSERT INTO doku_credit_resolution(operation_id,outcome,resolved_at_ms) VALUES(?,'released',?)").bind(operationId,clock()).run();
    if(result?.success!==true)throw Error('release not confirmed');},
   async complete(response){if(!dispatched||finished)throw Error('invalid settlement');finished=true;
    const usage=normalizeReceipt(response,model);
    if(!usage||typeof usage.requestId!=='string'||!usage.requestId||usage.model!==model||!int(usage.inputTokens,1)||!int(usage.outputTokens)||usage.inputTokens>inputBound||usage.outputTokens>outputBound)return false;
    const charged=creditsFor(usage.inputTokens,usage.outputTokens,minimumRates);
    if(charged>quote)return false;
    // The receipt and final debit commit as a single atomic batch; unique receipt prevents reuse.
    const result=await db.batch([
     db.prepare('INSERT INTO doku_credit_measured_amount(operation_id,receipt_id,credits) VALUES(?,?,?)').bind(operationId,model+':'+usage.requestId,charged),
     db.prepare("INSERT INTO doku_credit_resolution(operation_id,outcome,resolved_at_ms) VALUES(?,'settled',?)").bind(operationId,clock())
    ]);
    if(!Array.isArray(result)||result.length!==2||result.some(r=>r?.success!==true))throw Error('settlement not confirmed');
    return true;}
  });
 }});
}
