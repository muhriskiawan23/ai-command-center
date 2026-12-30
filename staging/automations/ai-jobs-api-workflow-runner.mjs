// Private hosted acceptance: synthetic sessions exist only in this workflow,
// never in the public Worker or production account database.
import {createAiJobsTursoDB,AI_JOBS_TURSO_URL} from './ai-jobs-turso-adapter.mjs';
import {handleAiJobRoute} from '../../src/automations/ai-job-route.js';
import {runMultiUserAiJobs} from '../../src/automations/ai-job-runtime.js';
const OWNER='bor-ai-api-smoke-v1', OTHER='bor-ai-api-other-v1';
const resolvePlan=async owner=>owner===OWNER?'basic':null;
export async function runApiWorkflowPilot(event,step,env,{clock=Date.now,dbFactory=createAiJobsTursoDB,execute=runMultiUserAiJobs}={}){
 let payload=event?.payload;
 if(typeof payload==='string'&&payload.length<=512)payload=JSON.parse(payload);
 const {pilot,runAt,expiresAt}=payload??{},now=clock();
 const guarded=()=>env.BOR_AI_JOBS_ENABLED==='true'&&env.BOR_AI_JOBS_RUNTIME_MODE==='multi_user_v1'&&
  env.BOR_AI_JOBS_STORAGE==='isolated_turso_v1'&&env.BOR_AI_JOBS_TURSO_URL===AI_JOBS_TURSO_URL&&
  env.BOR_TEXT_AI_DAILY_USD_LIMIT==='0.10'&&env.SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY==='2'&&!env.DB&&!env.BOR_CORE_RELEASE_CONFIG&&!!env.AI?.run;
 if(!guarded()||pilot!=='bor-ai-api-v1'||!Number.isSafeInteger(runAt)||!Number.isSafeInteger(expiresAt)||
  runAt<now-60000||runAt>now+120000||expiresAt<=now||expiresAt-runAt>480000)throw Error('api_pilot_unauthorized');
 const due=Math.ceil(runAt/60000)*60000;
 const db=()=>dbFactory({url:env.BOR_AI_JOBS_TURSO_URL,token:env.BOR_AI_JOBS_TURSO_TOKEN});
 const noRetry={retries:{limit:0,delay:'1 second'},timeout:'3 minutes'};
 async function client(DB,owner,path,body,secret){
  const request=new Request('https://synthetic.invalid/api/automations'+path,{method:body?'POST':'GET',
   headers:{Origin:'https://synthetic.invalid','Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const res=await handleAiJobRoute(request,{...env,DB,BOR_AI_JOBS_API_ENABLED:'true',BOR_AI_JOBS_PROPOSAL_SECRET:secret,CHAT_LIMITER:{limit:async()=>({success:true})}},
   {getSession:async()=>({id:owner}),activeSessionHash:async()=>owner===OWNER?'a'.repeat(64):'b'.repeat(64),
    readJsonRequest:async r=>({body:await r.json()}),sameOrigin:r=>r.headers.get('Origin')==='https://synthetic.invalid',resolvePlan,now:clock});
  return {status:res.status,...await res.json()};
 }
 const id=await step.do('create_confirmed_synthetic_schedule',noRetry,async()=>{
  const DB=db();
  if(await DB.prepare('SELECT id FROM ai_jobs WHERE user_id=? LIMIT 1').bind(OWNER).first())throw Error('api_pilot_prior_fixture');
  const secret=crypto.randomUUID()+crypto.randomUUID(), requestId=crypto.randomUUID();
  const p=await client(DB,OWNER,'/preview',{message:'Setiap hari jam '+new Date(due).toISOString().slice(11,16).replace(':','.')+' tulis satu kalimat tentang manfaat membaca',timezone:'UTC',requestId},secret);
  if(p.status!==200||p.kind!=='automation_proposal'||p.nextDue!==due)throw Error('api_pilot_preview_failed');
  const denied=await client(DB,OTHER,'/confirm',{confirm:true,proposal:p.proposal},secret);
  if(denied.status!==409)throw Error('api_pilot_owner_fence_failed');
  const confirmed=await client(DB,OWNER,'/confirm',{confirm:true,proposal:p.proposal},secret);
  if(confirmed.status!==201||confirmed.automation?.id!==requestId)throw Error('api_pilot_confirm_failed');
  return requestId;
 });
 await step.sleepUntil('wait_for_confirmed_schedule',new Date(due));
 return step.do('execute_and_read_result',noRetry,async()=>{
  const DB=db(),secret=crypto.randomUUID()+crypto.randomUUID();
  try {
   if(!guarded()||clock()<due||clock()>=expiresAt)throw Error('api_pilot_expired');
   await execute({...env,DB},{now:Math.floor(clock()/1000),resolvePlan,userIds:[OWNER]});
   const own=await client(DB,OWNER,'/runs?jobId='+id,null,secret),other=await client(DB,OTHER,'/runs?jobId='+id,null,secret);
   const list=await client(DB,OWNER,'',null,secret);
   if(own.status!==200||own.runs?.length!==1||own.runs[0].status!=='succeeded'||!own.runs[0].result||
      other.status!==200||other.runs?.length!==0||list.automations?.[0]?.next_run_at<=Math.floor(clock()/1000))throw Error('api_pilot_result_unverified');
   const paused=await client(DB,OWNER,'/pause',{id},secret);
   if(paused.status!==200)throw Error('api_pilot_pause_failed');
   return {status:'succeeded',users:1,runs:1,pausedSkipped:true,recurrenceAdvanced:true,apiConfirmed:true,ownerFenced:true};
  }finally{await DB.prepare("UPDATE ai_jobs SET status='paused' WHERE id=? AND user_id=? AND status='active'").bind(id,OWNER).run();}
 });
}
