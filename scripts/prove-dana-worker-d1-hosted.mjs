// Hosted DANA sandbox read-only HTTP verification. Never use merchant credentials.
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const origin = 'https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev';
const path = '/internal/d1-readiness';
const exact = (data, expected) => data && Object.keys(data).length === Object.keys(expected).length && Object.entries(expected).every(([k,v])=>data[k]===v);
function requireCheck(ok, label) { if (!ok) throw new Error(label); }

export async function verifyHosted({fetcher=fetch, token, authenticated=false}={}) {
  requireCheck(!authenticated || (typeof token==='string' && /^[0-9a-f]{64}$/.test(token)), 'Missing ephemeral QA token');
  const get = (pathname, bearer) => fetcher(origin+pathname, {
    method:'GET', redirect:'error', cache:'no-store',
    headers:bearer?{authorization:'Bearer '+bearer}:{},
    signal:AbortSignal.timeout(10000)
  });
  const noStore = r => (r.headers.get('cache-control')||'').toLowerCase().split(',').some(v=>v.trim()==='no-store');
  const health=await get('/health');
  requireCheck(health.status===200 && noStore(health), 'Health status/cache check failed');
  requireCheck(exact(await health.json(),{service:'dana-sandbox',phase:'onboarding',paymentEnabled:false,bindingEnabled:false}), 'Unexpected health state');
  let wrong=randomBytes(32).toString('hex');
  if(wrong===token) wrong=(wrong[0]==='0'?'1':'0')+wrong.slice(1);
  for(const bearer of [undefined,wrong]){
    const r=await get(path,bearer);
    requireCheck(r.status===404 && noStore(r),'QA rejection check failed');
  }
  if(authenticated){
    const r=await get(path,token);
    requireCheck(r.status===200 && noStore(r),'Authenticated QA status/cache check failed');
    requireCheck(exact(await r.json(),{ready:true,synthetic:true,paymentEnabled:false}),'Unexpected readiness evidence');
    const q=await get(path+'?qa=synthetic',token);
    requireCheck(q.status===404 && noStore(q),'QA query rejection failed');
  }
  return {publicHealth:true,unauthenticatedDenied:true,invalidTokenDenied:true,authenticatedD1:authenticated,queryRejected:authenticated,paymentEnabled:false};
}


// Separate synthetic callback check. No merchant data, valid signature, or order ID.
export async function verifyDisabledCallbacks({fetcher=fetch}={}) {
  const cases=[
    {path:'/v1.0/debit/notify',method:'POST',status:503,body:'{}',expected:'Payment notification processing is not enabled.'},
    {path:'/v1.0/auth/redirect',method:'GET',status:403,expected:'Account binding is not enabled.'},
    {path:'/checkout/return',method:'GET',status:200,expected:'Sandbox checkout return. Payment has not been verified. No package or credits have been activated.'}
  ];
  for(const c of cases){
    const r=await fetcher(origin+c.path,{method:c.method,redirect:'error',cache:'no-store',...(c.body?{body:c.body,headers:{'content-type':'application/json'}}:{}),signal:AbortSignal.timeout(10000)});
    requireCheck(r.status===c.status && (r.headers.get('cache-control')||'').toLowerCase().split(',').some(v=>v.trim()==='no-store'),'Callback status/cache check failed');
    requireCheck(await r.text()===c.expected,'Unexpected callback response');
  }
  return {unsignedNotifyDenied:true,accountBindingDenied:true,checkoutReturnUnverified:true,paymentEnabled:false};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const args=process.argv.slice(2);
  const authenticated=args.length===1 && args[0]==='--authenticated';
  const callbacks=args.length===1 && args[0]==='--disabled-callbacks';
  if(args.length && !authenticated && !callbacks){console.error('Unsupported arguments');process.exitCode=1;}
  else{
    try{
      if(authenticated && process.env.DANA_QA_LOGGING_VERIFIED!=='true') throw new Error('Logging gate not confirmed');
      const result=callbacks?await verifyDisabledCallbacks():await verifyHosted({authenticated,token:authenticated?process.env.DANA_QA_EPHEMERAL_TOKEN:undefined});
      console.log(JSON.stringify(result));
    }catch{console.error('Hosted QA failed; no request or secret details logged');process.exitCode=1;}
  }
}
