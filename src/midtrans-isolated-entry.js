import {handleSandboxPayment} from './midtrans-sandbox-worker.js';
// Independent database identity fence. Never use the production or DANA DB.
export async function handleIsolatedMidtrans(request,env,providerFetch=fetch) {
 const unavailable=()=>Response.json({error:'Sandbox unavailable'},{status:404,headers:{'Cache-Control':'no-store'}});
 if(env.PAYMENT_SANDBOX_ENABLED!=='true'||!env.SANDBOX_DB?.prepare||env.SANDBOX_DB===env.DB||env.SANDBOX_DB===env.DANA_SANDBOX_DB||env.SANDBOX_DB===env.DANA_COMMERCIAL_DB||!env.MIDTRANS_SANDBOX_SERVER_KEY?.startsWith('SB-Mid-server-')||!env.MIDTRANS_SANDBOX_SIGNATURE_SECRET_KEY?.trim()||env.MIDTRANS_SANDBOX_SIGNATURE_SECRET_KEY===env.MIDTRANS_SANDBOX_SERVER_KEY||!env.MIDTRANS_SANDBOX_MERCHANT_ID?.trim()||!(env.SANDBOX_OPERATOR_TOKEN?.length>=32))return unavailable();
 try {
  const identity=await env.SANDBOX_DB.prepare('SELECT service, schema_version FROM bor_midtrans_sandbox_identity WHERE id=1').first();
  if(identity?.service!=='bor-midtrans-sandbox-v1'||identity.schema_version!==1)return unavailable();
 }catch{return unavailable();}
 return handleSandboxPayment(request,env,providerFetch);
}
export default {fetch:(request,env)=>handleIsolatedMidtrans(request,env)};
