// Isolated server-owned synthetic reversal fixture; not merchant authentication.
import {openCompanyFinanceFixture} from './company-finance-fixture-db.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9:_-]{1,128}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799999;
const cols=['order_id','user_id','original_ref','reversal_ref','kind','amount_idr','observed_ms','source'];
export async function recordOfficialReversalFixture(env,{owner,orderId,proof,now}={}){
 if(env?.BOR_COMPANY_FINANCE_RUNTIME_MODE!=='isolated_synthetic_v1'||env?.BOR_COMPANY_OFFICIAL_REVERSAL_FIXTURE_ENABLED!=='true')throw Error('disabled');
 if(typeof owner!=='string'||!/^\d{6,128}$/.test(owner)||!id(orderId)||!time(now)||!proof||proof.source!=='synthetic_reversal_fixture'||proof.orderId!==orderId||proof.status!=='confirmed'||proof.currency!=='IDR'||!['refund','chargeback'].includes(proof.kind)||!id(proof.originalReference)||!id(proof.reversalReference)||typeof proof.amountIdr!=='string'||!/^[1-9]\d{0,8}$/.test(proof.amountIdr)||!time(proof.observedAtMs)||proof.observedAtMs>now)throw Error('invalid synthetic reversal');
 const db=await openCompanyFinanceFixture(env);
 const values=[orderId,owner,proof.originalReference,proof.reversalReference,proof.kind,Number(proof.amountIdr),proof.observedAtMs,proof.source];
 const w=await db.prepare('INSERT INTO company_official_reversal_fixture('+cols.join(',')+') VALUES(?,?,?,?,?,?,?,?)').bind(...values).run();
 if(![0,1].includes(w?.meta?.changes))throw Error('unknown reversal write outcome');
 const saved=await db.prepare('SELECT * FROM company_official_reversal_fixture WHERE order_id=? AND user_id=?').bind(orderId,owner).first();
 const review=await db.prepare('SELECT * FROM company_official_reversal_review WHERE order_id=? AND user_id=?').bind(orderId,owner).first();
 if(!saved||cols.some((k,i)=>saved[k]!==values[i])||!review||review.order_id!==orderId||review.user_id!==owner||review.kind!==proof.kind||review.amount_idr!==Number(proof.amountIdr)||review.observed_ms!==proof.observedAtMs||review.term_id!=='official:'+orderId||review.spendable_units!==0||review.disposition!=='review_required'||![review.grant_units,review.held_units,review.spent_units,review.remaining_units].every(x=>Number.isSafeInteger(x)&&x>=0)||review.grant_units<=0||review.held_units+review.spent_units+review.remaining_units!==review.grant_units)throw Error('reversal readback mismatch');
 return Object.freeze({orderId,kind:proof.kind,duplicate:w.meta.changes===0,reviewRequired:true,newUsageBlocked:true,synthetic:true,moneyRefundExecuted:false,commercialEntitlement:false});
}
