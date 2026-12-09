// Offline workload scenario; not observed production usage, a pricing activation, or a quality benchmark.
// 2026-12-09, #713 / #714. Standard short-context rates, no paid API calls.
// https://developers.openai.com/api/docs/models/gpt-6-luna
// https://developers.openai.com/api/docs/models/gpt-6.1-terra
// https://developers.openai.com/api/docs/models/gpt-6.2-sol
// https://www.tavily.com/pricing
// All money is integer microUSD. Task rows: [name, modeled cost, Basic count, Pro count].
// Chat: 1500 input + 400 billed output; research: 2 Tavily basic credits and Terra synthesis.
// Memory: 5000 embedding tokens at assumed $0.02/M plus Luna; storage/retrieval ops separate.
// Automation: aggregate Luna tokens; agent: three Terra calls; Forge: aggregate Sol tokens,
// not a complete multi-file coding run; extra sandbox/tools/compute not included.
// Creative: $0.04 placeholder allowance, not a validated image tariff.
// No cache discounts assumed. 20% workload reserve is an assumption; not a tariff or customer debit.
// Price decision: recommend Basic $3.99/500 credits and Pro $9.99/2000 credits for controlled launch,
// subject to actual metering, invoice reconciliation, quality and all existing release/security gates.
// Cost ceiling 1000 microUSD/credit; use fractional subcredits and cumulative integer rounding.
// Server-side atomic per-user/global worst-case reservation, actual provider usage settlement,
// versioned tariffs, bounded retries/output/tools, no charge for platform-caused failure,
// no silent downgrade, no entitlement reduction, no cross-tenant context or cache leakage.
// Route simple tasks to quality-approved efficient models; select relevant memory/repo snippets,
// preserve recent user instructions, compare quality on long threads; account for summarization cost.
// Expose balance, preflight cost range and 50/80/95% alerts; explicit approval for higher-cost work.
// Record actual provider expense separately from customer credit ledger; never count credits as cash.
// Require quality tests, real usage receipts and provider invoices before pricing publication.
// Earlier financial stress model assumed 2x cost and bounded free tier; this fixture does not replace it.
// No launch if funds cannot cover commitments. No changes to active price, payments, or runtime.
// Run: node evaluation/company-plan-workload-envelope.mjs

function simulate(){
  const cost=(i,o,ir,or)=>Math.ceil((i*ir+o*or)/1000000);
  // rates in microUSD per million tokens, no cache discount assumed.
  const luna=(i,o)=>cost(i,o,100000,500000);
  const terra=(i,o)=>cost(i,o,1000000,5000000);
  const sol=(i,o)=>cost(i,o,2000000,10000000);
  const tasks=[
    ["chat",luna(1500,400),300,1000],
    ["research",terra(3000,600)+2*8000,6,25],
    ["memory",luna(1000,400)+100,10,40],
    ["automation",luna(5000,1000),10,30],
    ["agent",3*terra(2000,400),2,10],
    ["forge",sol(10000,1000),2,10],
    ["creative",40000,1,5]
  ];
  const result={tasks,context:{before:luna(6000,400),after:luna(1500,400)},plans:{}};
  for(const [name,idx,budget,price] of [["basic",2,500000,3990000],["pro",3,2000000,9990000]]){
    const base=tasks.reduce((s,t)=>s+t[1]*t[idx],0);
    const reserve=Math.ceil(base*1.2);
    result.plans[name]={price,budget,base,reserve,headroom:budget-reserve,allChat:Math.floor(budget/(luna(1500,400)*1.2)),doubleTariff:base*2,withinBudget:reserve<=budget};
  }
  if(result.plans.basic.base!==375000||result.plans.pro.base!==1566000||result.context.before!==800||result.context.after!==350||!result.plans.basic.withinBudget||!result.plans.pro.withinBudget||result.plans.basic.doubleTariff<=500000||result.plans.pro.doubleTariff<=2000000)throw Error("fixture regression");
  return result;
}
console.log(JSON.stringify(simulate(),null,2));
