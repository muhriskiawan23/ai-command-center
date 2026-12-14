// Observe-only HTTP boundary; no success acknowledgement or fulfillment.
const origin='https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev';
const path='/v1.0/debit/notify';
const headers={'content-type':'application/json; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff','x-frame-options':'DENY','content-security-policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"};
export function notifyEnabled(env){return env?.DANA_SANDBOX_NOTIFY_ENABLE==='observe-only'&&env?.DANA_SANDBOX_ENVIRONMENT==='sandbox';}
export function isolatedDanaBinding(env){
 const db=env?.DANA_SANDBOX_DB;
 return !!db&&typeof db.prepare==='function'&&![env.DB,env.BILLING_DB,env.BILLING_SHADOW_DB,env.COMPANY_FINANCE_FIXTURE_DB].includes(db);
}
export function createDanaNotifyBoundary({base,observe,clock=Date.now}){
 return Object.freeze({async fetch(request,env){
  const url=new URL(request.url);
  if(!notifyEnabled(env)||request.method!=='POST'||url.origin!==origin||url.pathname!==path)return base.fetch(request,env);
  if(!url.search&&!url.hash&&isolatedDanaBinding(env))try{await observe(request,env);}catch{/* No raw exception or payload exposure. */}
  // Pending acknowledgement regardless of the observation result. DANA may redeliver;
  // the durable query claim prevents another automatic provider query.
  const timestamp=new Date(clock()+25200000).toISOString().slice(0,19)+'+07:00';
  return new Response(JSON.stringify({responseCode:'5005601',responseMessage:'Internal Server Error'}),{status:500,headers:{...headers,'x-timestamp':timestamp}});
 }});
}
