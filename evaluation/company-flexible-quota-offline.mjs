// Offline reference only for #713 / #714; approved UX: unused daily allowance is not forfeited.
// Draft Basic $3.99 / 500 credits, Pro $9.99 / 2000 credits, each 30 x 24h from verified activation.
// No daily credit grant; daily request count is a separate configurable guard (term-relative 24h windows,
// not a committed local-midnight UX). Customer can spend their monthly pool flexibly.
// Price, daily guard thresholds and expiration policy beyond the paid term are not published here.
// All input is synthetic. Real server MUST use trusted clock, authenticated tenant + term IDs,
// durable atomic reservations shared with global provider budget, verified usage receipts,
// and persistent idempotency. Do not release unknown/in-flight costs or use browser claims.
// settle(0) is only valid with confirmed zero customer debit; provider costs for platform failure
// must still be independently recorded and reconciled. Overrun requires operator reconciliation.
// Expired terms can settle pending requests but cannot create new ones. New term grants only after
// verified payment, with durable unique order and term IDs (not implemented in this reference).
// Topups, refunds, billing tariff conversion, runtime routing and reporting remain separate work.
// Run standalone: node evaluation/company-flexible-quota-offline.mjs
function createFlexibleQuota({sku,startsAtMs,dailyRequestCap}){
  const DAY=86400000;
  const cap={basic:500000,pro:2000000}[sku]; // milli-credits: one unit = one microUSD at draft tariff
  if(!["basic","pro"].includes(sku)||!Number.isSafeInteger(startsAtMs)||startsAtMs<0||startsAtMs>Number.MAX_SAFE_INTEGER-30*DAY||!Number.isSafeInteger(dailyRequestCap)||dailyRequestCap<1)throw new TypeError("invalid plan");
  const end=startsAtMs+30*DAY, jobs=new Map(), days=new Map();
  let spent=0,held=0,last=startsAtMs;
  function clock(now){if(!Number.isSafeInteger(now)||now<last)throw new RangeError("nonmonotonic clock");}
  function qty(n){if(!Number.isSafeInteger(n)||n<0||n>cap)throw new RangeError("invalid quota amount");}
  function key(id){if(typeof id!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(id))throw new TypeError("invalid operation ID");}
  function reserve(id,estimate,now){
    key(id);qty(estimate);clock(now);
    if(estimate===0)throw new RangeError("zero reservation");
    const old=jobs.get(id);
    if(old){if(old.estimate!==estimate)throw new Error("conflicting replay");last=now;return {created:false,status:old.status};}
    if(now>=end)throw new Error("term expired");
    const day=Math.floor((now-startsAtMs)/DAY),count=days.get(day)||0;
    if(count>=dailyRequestCap)throw new Error("daily rate limit");
    if(estimate>cap-spent-held)throw new Error("monthly credits insufficient");
    jobs.set(id,{estimate,status:"pending"});days.set(day,count+1);held+=estimate;last=now;
    return {created:true,status:"pending"};
  }
  function settle(id,actual,now){
    key(id);qty(actual);clock(now);
    const j=jobs.get(id);if(!j)throw new Error("unknown reservation");
    if(j.status==="settled"){if(j.actual!==actual)throw new Error("conflicting settlement");last=now;return {posted:false};}
    if(actual>j.estimate)throw new Error("overrun: retain reservation for reconciliation");
    held-=j.estimate;spent+=actual;j.actual=actual;j.status="settled";last=now;return {posted:true};
  }
  function snapshot(now){
    clock(now);last=now;const day=Math.floor((now-startsAtMs)/DAY);
    return {sku,startsAtMs,end,expired:now>=end,monthlyMilliCredits:cap,spent,held,remaining:cap-spent-held,available:now>=end?0:cap-spent-held,dailyRequests:days.get(day)||0,dailyRequestCap};
  }
  return Object.freeze({reserve,settle,snapshot});
}

function selfTest(make){
  let passed=0;const DAY=86400000;
  const eq=(a,b)=>{if(a!==b)throw Error(`expected ${b}, got ${a}`);passed++;};
  const throws=(fn)=>{let yes=false;try{fn()}catch{yes=true}if(!yes)throw Error("expected rejection");passed++;};
  const newQ=(sku="basic",dailyRequestCap=2)=>make({sku,startsAtMs:0,dailyRequestCap});
  let q=newQ();
  eq(q.snapshot(5*DAY).available,500000);
  eq(q.reserve("a",100000,5*DAY).created,true);
  eq(q.reserve("a",100000,5*DAY).created,false);
  throws(()=>q.reserve("a",99999,5*DAY));
  eq(q.settle("a",35000,5*DAY).posted,true);
  eq(q.settle("a",35000,5*DAY).posted,false);
  throws(()=>q.settle("a",34000,5*DAY));
  eq(q.snapshot(5*DAY).available,465000);
  q.reserve("b",1000,5*DAY);
  throws(()=>q.reserve("c",1000,5*DAY));
  eq(q.snapshot(6*DAY).dailyRequests,0);
  eq(q.snapshot(6*DAY).available,464000);
  q.reserve("c",464000,6*DAY);
  throws(()=>q.reserve("d",1,6*DAY));
  throws(()=>q.settle("b",1001,6*DAY));
  eq(q.snapshot(6*DAY).held,465000);
  q.settle("b",0,6*DAY);
  eq(q.snapshot(6*DAY).available,1000);
  eq(q.snapshot(30*DAY).available,0);
  throws(()=>q.reserve("expired",1,30*DAY));
  q.settle("c",464000,30*DAY);
  eq(q.snapshot(30*DAY).spent,499000);
  throws(()=>q.snapshot(29*DAY));
  for(const sku of ["basic","pro"]){
    q=newQ(sku,100);const cap=q.snapshot(0).monthlyMilliCredits;
    for(let day=0;day<30;day++){q.reserve("day"+day,Math.floor(cap/30),day*DAY);q.settle("day"+day,Math.floor(cap/30),day*DAY);}
    eq(q.snapshot(29*DAY).available,cap-30*Math.floor(cap/30));
    eq(q.snapshot(30*DAY).available,0);
    const next=make({sku,startsAtMs:30*DAY,dailyRequestCap:100});
    eq(next.snapshot(30*DAY).available,cap);
  }
  throws(()=>newQ("free"));throws(()=>newQ("basic",0));
  q=newQ();throws(()=>q.reserve("negative",-1,0));throws(()=>q.reserve("fraction",0.5,0));throws(()=>q.settle("missing",0,0));
  return passed;
}

console.log(JSON.stringify({passed:selfTest(createFlexibleQuota),mode:"offline-only"}));
