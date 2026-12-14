// QA-only internal runtime proof. No public ingress or live provider dispatch.
// Cron is temporary and explicitly armed in the isolated D1, with a deadline.
// No retry of partial/ambiguous phases.
import qa from './hosted-qa-worker.mjs';
const phases=['phase-one','phase-two','phase-core','phase-typed','phase-mixed','phase-gateway','phase-outbox','phase-outbox-recovery'];
const expected=[7,7,4,3,3,2,1,2];
async function armed(env){
 const r=await env.DB.prepare("SELECT mode,expires_at FROM hosted_qa_private_control WHERE id=1").first();
 return r?.mode==='synthetic'&&Number.isSafeInteger(r.expires_at)&&Date.now()<r.expires_at;
}
const hidden=()=>new Response(null,{status:404});
// Named loopback entrypoint only; default fetch never serves a QA request.
// No provider binding is passed into the original fixture handler.
export const PrivatePhase={async fetch(request,env){
 if(!await armed(env)||request.method!=='POST'||request.headers.get('Authorization')!=='Bearer '+env.QA_SECRET)return hidden();
 const key=new URL(request.url).pathname.slice(4);
 if(!phases.includes(key))return hidden();
 return qa.fetch(request,{DB:env.DB,QA_SECRET:env.QA_SECRET});
}};
export default {
 async fetch(){return hidden()},
 async scheduled(controller,env,ctx){
  if(!await armed(env))return;
  const claim=await env.DB.prepare("INSERT OR IGNORE INTO hosted_qa_runs(phase,state) VALUES('private-run','started')").run();
  if(claim.meta?.changes!==1)return;
  const evidence={mode:'private-cron-loopback',providerInvoked:false,phases:[],candidate:'060a2ba6439ec6e6e92d228cb0b4396696b75f28'};
  let state='failed';
  try{
   if(!ctx.exports?.PrivatePhase?.fetch)throw Error('loopback_unavailable');
   for(let i=0;i<phases.length;i++){
    if(!await armed(env))throw Error('private_arm_expired');
    const phase=phases[i],r=await ctx.exports.PrivatePhase.fetch(new Request('https://qa.invalid/qa/'+phase,{method:'POST',headers:{Authorization:'Bearer '+env.QA_SECRET}}));
    const b=await r.json();
    evidence.phases.push({phase,status:r.status,cases:Array.isArray(b.cases)?b.cases:[]});
    if(r.status!==200||b.cases?.length!==expected[i]||b.fixtureProviderBindings!==0)throw Error('private_phase_failed');
   }
   state='passed';
  }catch(e){evidence.reason=String(e?.message??e).slice(0,200);}
  await env.DB.prepare("UPDATE hosted_qa_runs SET state=?,evidence_json=? WHERE phase='private-run' AND state='started'").bind(state,JSON.stringify(evidence)).run();
 }
};
