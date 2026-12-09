// Offline funding/expense reference for #713. No production or provider calls.
// Global funding is verified available cash for ONE allocation horizon, NOT gross sales.
// All monetary quantities exact bigint microUSD. Free reserve is ring-fenced.
// Term admission reserves the entire approved draft provider-cost allowance; an
// additional conservative failure buffer is reserved per paid operation. This
// may queue paid work when buffer is insufficient; size it before opening sales.
// Customer debit excludes platform-caused failures but actual provider expense does not.
// Only trusted, final, globally namespaced provider receipts may settle a job.
// Keep ambiguous/in-flight or over-bound receipts held and reconcile independently.
// No cash replenishment, topups, refunds, time validation, rate conversion, provider-specific
// balance allocation, or general ledger posting in this reference. Expense projection is not cash.
// Production requires atomic persistent tenant/term/job identities, unique receipts, term
// expiry verification, idempotent journal writes, provider-specific budgets, and existing
// daily rate limits; do not replace src/provider-budget-pools.js or URL Reader protections.
// Run: node evaluation/company-funding-ledger-offline.mjs
function createFundingLedger({fundedMicroUsd,freePoolMicroUsd}){
  // Reference state machine; all quantities BigInt microUSD (draft 1 milli-credit = 1 microUSD).
  const uint=(x)=>{if(typeof x!=="bigint"||x<0n)throw new TypeError("nonnegative bigint required");return x;};
  const key=(x)=>{if(typeof x!=="string"||!/^[A-Za-z0-9:_-]{1,128}$/.test(x))throw new TypeError("invalid key");return x;};
  uint(fundedMicroUsd);uint(freePoolMicroUsd);
  if(freePoolMicroUsd>fundedMicroUsd)throw new RangeError("free pool unfunded");
  const terms=new Map(), jobs=new Map(), receipts=new Map();
  let paidSpent=0n,freeSpent=0n,freeHeld=0n,paidLiability=0n,contingencyHeld=0n;
  const available=()=>fundedMicroUsd-freePoolMicroUsd-paidSpent-paidLiability-contingencyHeld;
  function admit({termId,sku}){
    key(termId);if(!["basic","pro"].includes(sku))throw new TypeError("invalid SKU");
    const grant=sku==="basic"?500000n:2000000n;
    const old=terms.get(termId);if(old){if(old.sku!==sku)throw Error("conflicting term");return false;}
    if(grant>available())throw Error("paid obligations unfunded");
    terms.set(termId,{sku,remaining:grant,held:0n,closed:false});paidLiability+=grant;return true;
  }
  function reserve({jobId,termId=null,maxProvider,maxDebit}){
    key(jobId);uint(maxProvider);uint(maxDebit);
    if(maxProvider===0n||maxDebit>maxProvider)throw Error("invalid bounds");
    const old=jobs.get(jobId);
    if(old){if(old.termId!==termId||old.maxProvider!==maxProvider||old.maxDebit!==maxDebit)throw Error("conflicting job");return false;}
    if(termId===null){
      if(maxDebit!==0n||maxProvider>freePoolMicroUsd-freeSpent-freeHeld)throw Error("free budget unavailable");
      freeHeld+=maxProvider;
    }else{
      key(termId);const t=terms.get(termId);
      if(!t||t.closed||maxDebit>t.remaining-t.held)throw Error("term credit unavailable");
      // Reserve the entire possible provider cost as extra contingency because a
      // platform failure may have zero customer debit. Do not rely on paid credits
      // to cover such failures, and never borrow from free or other paid terms.
      if(maxProvider>available())throw Error("failure contingency unavailable");
      t.held+=maxDebit;contingencyHeld+=maxProvider;
    }
    jobs.set(jobId,{termId,maxProvider,maxDebit,settled:false});return true;
  }
  function settle({jobId,receiptId,providerCost,customerDebit}){
    key(jobId);key(receiptId);uint(providerCost);uint(customerDebit);
    const j=jobs.get(jobId);if(!j)throw Error("unknown job");
    if(j.settled){
      if(j.receiptId!==receiptId||j.providerCost!==providerCost||j.customerDebit!==customerDebit)throw Error("conflicting settlement");
      return false;
    }
    if(receipts.has(receiptId))throw Error("duplicate provider receipt");
    if(providerCost>j.maxProvider||customerDebit>j.maxDebit||customerDebit>providerCost)throw Error("overrun: retain reservation; reconcile");
    if(j.termId===null){if(customerDebit!==0n)throw Error("free debit");freeHeld-=j.maxProvider;freeSpent+=providerCost;}
    else{
      const t=terms.get(j.termId);
      t.held-=j.maxDebit;t.remaining-=customerDebit;
      paidLiability-=customerDebit;contingencyHeld-=j.maxProvider;paidSpent+=providerCost;
    }
    Object.assign(j,{settled:true,receiptId,providerCost,customerDebit});receipts.set(receiptId,jobId);return true;
  }
  function closeTerm(termId){
    key(termId);const t=terms.get(termId);if(!t)throw Error("unknown term");if(t.closed)return false;
    // Caller must independently verify the service term has expired, and no
    // outstanding job (including zero-debit jobs) remains unresolved.
    if([...jobs.values()].some(j=>j.termId===termId&&!j.settled))throw Error("pending work");
    paidLiability-=t.remaining;t.remaining=0n;t.closed=true;return true;
  }
  function snapshot(){
    return {fundedMicroUsd,freePoolMicroUsd,freeSpent,freeHeld,paidSpent,paidLiability,contingencyHeld,uncommitted:available(),totalProviderExpense:paidSpent+freeSpent,freeAvailable:freePoolMicroUsd-freeSpent-freeHeld};
  }
  return Object.freeze({admit,reserve,settle,closeTerm,snapshot});
}

function testFunding(make){
  let n=0;
  const eq=(a,b)=>{if(a!==b)throw Error(`expected ${b}, got ${a}`);n++;};
  const reject=(fn)=>{let x=false;try{fn()}catch{x=true}if(!x)throw Error("expected rejection");n++;};
  const q=make({fundedMicroUsd:4000000n,freePoolMicroUsd:500000n});
  eq(q.admit({termId:"a",sku:"basic"}),true);eq(q.admit({termId:"a",sku:"basic"}),false);
  reject(()=>q.admit({termId:"a",sku:"pro"}));
  q.admit({termId:"p",sku:"pro"});
  eq(q.snapshot().paidLiability,2500000n);eq(q.snapshot().uncommitted,1000000n);
  reject(()=>q.admit({termId:"p2",sku:"pro"}));
  q.reserve({jobId:"f",maxProvider:500000n,maxDebit:0n});
  reject(()=>q.reserve({jobId:"f2",maxProvider:1n,maxDebit:0n}));
  eq(q.snapshot().uncommitted,1000000n);
  const j={jobId:"j",termId:"a",maxProvider:300000n,maxDebit:300000n};
  eq(q.reserve(j),true);eq(q.reserve(j),false);
  reject(()=>q.reserve({...j,maxDebit:200000n}));
  reject(()=>q.reserve({...j,jobId:"j2"}));
  reject(()=>q.closeTerm("a"));
  eq(q.snapshot().contingencyHeld,300000n);
  const s={jobId:"j",receiptId:"provider:r1",providerCost:200000n,customerDebit:0n};
  reject(()=>q.settle({...s,providerCost:300001n}));
  eq(q.snapshot().contingencyHeld,300000n);
  eq(q.settle(s),true);eq(q.settle(s),false);
  reject(()=>q.settle({...s,customerDebit:1n}));
  eq(q.snapshot().paidLiability,2500000n);eq(q.snapshot().paidSpent,200000n);
  eq(q.snapshot().uncommitted,800000n);
  q.reserve({jobId:"ok",termId:"a",maxProvider:500000n,maxDebit:500000n});
  reject(()=>q.settle({jobId:"ok",receiptId:"provider:r1",providerCost:100n,customerDebit:100n}));
  q.settle({jobId:"ok",receiptId:"provider:r2",providerCost:500000n,customerDebit:500000n});
  eq(q.snapshot().paidLiability,2000000n);
  eq(q.snapshot().uncommitted,800000n);
  q.settle({jobId:"f",receiptId:"provider:f",providerCost:400000n,customerDebit:0n});
  eq(q.snapshot().freeAvailable,100000n);eq(q.snapshot().totalProviderExpense,1100000n);
  eq(q.closeTerm("p"),true);eq(q.closeTerm("p"),false);eq(q.snapshot().paidLiability,0n);
  reject(()=>q.reserve({jobId:"expired",termId:"p",maxProvider:1n,maxDebit:1n}));
  // 100-account capacity case, full consumption, with isolated Free pool.
  const many=make({fundedMicroUsd:130000000n,freePoolMicroUsd:1000000n});
  for(let i=0;i<100;i++)many.admit({termId:"t"+i,sku:i<50?"basic":"pro"});
  eq(many.snapshot().paidLiability,125000000n);
  for(let i=0;i<100;i++){
    const max=i<50?500000n:2000000n;
    many.reserve({jobId:"m"+i,termId:"t"+i,maxProvider:max,maxDebit:max});
    many.settle({jobId:"m"+i,receiptId:"r"+i,providerCost:max,customerDebit:max});
  }
  eq(many.snapshot().paidSpent,125000000n);eq(many.snapshot().paidLiability,0n);
  eq(many.snapshot().uncommitted,4000000n);
  return n;
}

console.log(JSON.stringify({passed:testFunding(createFundingLedger),mode:"offline-only"}));
