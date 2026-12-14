import {previewCompanyTopup} from './company-topup-preview.js';
import {parseUsdMicro} from './credit-metering.js';
import {openCompanyFinanceFixture} from './company-finance-fixture-db.js';
// Server-owned synthetic input only. Never called by a public endpoint.
// The receipt source marker is NOT merchant authentication.
export async function grantSyntheticTopup(env,{owner,termId,orderId,pack,quoteInputs,payment,now}){
 if(env?.BOR_COMPANY_FINANCE_RUNTIME_MODE!=='isolated_synthetic_v1'||env?.BOR_COMPANY_TOPUP_FIXTURE_ENABLED!=='true')throw Error('disabled');
 const valid=x=>typeof x==='string'&&/^[A-Za-z0-9:_-]{1,128}$/.test(x);
 if(!/^\d{6,128}$/.test(owner)||typeof owner!=='string'||!valid(termId)||!valid(orderId)||!valid(pack?.version)||!valid(payment?.reference)||!Number.isSafeInteger(now)||now<0)throw Error('invalid identity');
 const q=previewCompanyTopup({pack,quoteInputs});
 if(!q.passesMarginScreen||pack.credits>2000||payment.source!=='synthetic_merchant_fixture'||payment.status!=='settled'||payment.currency!=='IDR'||payment.orderId!==orderId||payment.amountIdr!==q.lockedIdrPreview||!Number.isSafeInteger(payment.paidAtMs)||payment.paidAtMs<q.issuedAtMs||payment.paidAtMs>=q.expiresAtMs||payment.paidAtMs>now)throw Error('invalid synthetic topup');
 const price=parseUsdMicro(q.priceUsd),idr=BigInt(q.lockedIdrPreview),units=pack.credits*1000;
 if(price>1000000000n||idr>1000000000n||price<=BigInt(units)*2n)throw Error('topup bound');
 const db=await openCompanyFinanceFixture(env);
 const args=[orderId,payment.reference,termId,owner,payment.paidAtMs,units,Number(price),Number(idr),pack.version];
 const result=await db.prepare('INSERT INTO company_topup_grant_fixture(order_id,receipt_ref,term_id,user_id,paid_ms,units,price_micro_usd,amount_idr,version) SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM company_credit_terms WHERE term_id=? AND user_id=? AND starts_ms<=? AND ends_ms>?)').bind(...args,termId,owner,now,now).run();
 if(result?.meta?.changes!==1)throw Error('no active term or unknown write outcome');
 return {mode:'synthetic_only',commercialEntitlement:false};
}
