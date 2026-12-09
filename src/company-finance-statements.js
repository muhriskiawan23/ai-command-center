// The current journal lacks bank settlements, owner capital, taxes, fees and refunds.
// This is a partial synthetic statement, not actual cash flow or statutory accounts.
export function projectCompanyStatements(rows){
 const allowed=new Set(['payment_clearing','deferred_subscription_revenue','subscription_revenue','provider_expense_free','provider_expense_basic','provider_expense_pro','provider_payable']);
 const net=new Map();
 if(!Array.isArray(rows)||rows.length>allowed.size)throw Error('invalid trial balance');
 const money=v=>{if(typeof v!=='string'||!/^(0|[1-9]\d{0,17})$/.test(v))throw Error('invalid amount');return BigInt(v)};
 let debit=0n,credit=0n;
 for(const r of rows){if(!allowed.delete(r.account))throw Error('invalid account');const d=money(r.debit),c=money(r.credit);debit+=d;credit+=c;net.set(r.account,d-c)}
 if(debit!==credit)throw Error('unbalanced trial balance');
 const at=k=>net.get(k)||0n;
 const clearing=at('payment_clearing'),deferred=-at('deferred_subscription_revenue'),revenue=-at('subscription_revenue'),payable=-at('provider_payable');
 const free=at('provider_expense_free'),basic=at('provider_expense_basic'),pro=at('provider_expense_pro');
 const expenses=free+basic+pro,contribution=revenue-expenses;
 if([clearing,deferred,revenue,payable,free,basic,pro].some(x=>x<0n)||clearing!==deferred+revenue||payable!==expenses||clearing!==deferred+payable+contribution)throw Error('unexpected journal relationship');
 return {mode:'synthetic_partial_statements',currency:'USD',revenueMicroUsd:String(revenue),providerExpenseMicroUsd:String(expenses),contributionBeforeOtherCostsMicroUsd:String(contribution),paymentClearingMicroUsd:String(clearing),deferredRevenueMicroUsd:String(deferred),providerPayableMicroUsd:String(payable),cashFlowMicroUsd:null,netProfitMicroUsd:null,limitations:['no bank settlement evidence','top-up revenue excluded','no other operating expense, tax, fees, refunds or owner capital']};
}
