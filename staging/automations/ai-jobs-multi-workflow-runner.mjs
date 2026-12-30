import { createAiJobsTursoDB, AI_JOBS_TURSO_URL } from './ai-jobs-turso-adapter.mjs';
import { runMultiUserAiJobs } from '../../src/automations/ai-job-runtime.js';

const BASIC='bor-ai-multi-basic-v1', PRO='bor-ai-multi-pro-v1';
const FIXTURES=[
  {id:'bor-ai-multi-basic-daily-v1',user:BASIC,plan:'basic',prompt:'Tulis satu kalimat sapaan pagi dalam bahasa Indonesia.',status:'active'},
  {id:'bor-ai-multi-pro-daily-v1',user:PRO,plan:'pro',prompt:'Buat daftar tiga langkah menata meja kerja.',status:'active'},
  {id:'bor-ai-multi-basic-paused-v1',user:BASIC,plan:'basic',prompt:'Tulis satu kata: DIJEDA.',status:'paused'},
];
const resolvePlan=async id=>id===BASIC?'basic':id===PRO?'pro':null;
function guarded(env){
  return env.BOR_AI_JOBS_ENABLED==='true'&&env.BOR_AI_JOBS_RUNTIME_MODE==='multi_user_v1'&&
    env.BOR_AI_JOBS_STORAGE==='isolated_turso_v1'&&env.BOR_AI_JOBS_TURSO_URL===AI_JOBS_TURSO_URL&&
    env.BOR_TEXT_AI_DAILY_USD_LIMIT==='0.10'&&env.SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY==='2'&&
    env.BOR_AI_JOBS_DAILY_LIMIT==='1'&&!env.DB&&!env.BOR_CORE_RELEASE_CONFIG&&
    typeof env.TAVILY_API_KEY==='string'&&!!env.AI?.run;
}
export async function runMultiWorkflowPilot(event,step,env,{clock=Date.now,dbFactory=createAiJobsTursoDB,execute=runMultiUserAiJobs}={}){
  let payload=event?.payload;
  if(typeof payload==='string'&&payload.length<=512){try{payload=JSON.parse(payload)}catch{throw Error('multi_pilot_unauthorized')}}
  const {pilot,runAt,expiresAt}=payload??{}, now=clock();
  if(!guarded(env)||pilot!=='bor-ai-multi-v1'||!Number.isSafeInteger(runAt)||!Number.isSafeInteger(expiresAt)||
    expiresAt<=now||expiresAt-runAt>480000||runAt>expiresAt||runAt>now+120000||now-runAt>480000)throw Error('multi_pilot_unauthorized');
  const db=()=>dbFactory({url:env.BOR_AI_JOBS_TURSO_URL,token:env.BOR_AI_JOBS_TURSO_TOKEN});
  const queryJobs=DB=>DB.prepare('SELECT id,user_id,prompt,kind,status,next_run_at,schedule_json FROM ai_jobs WHERE user_id IN (?,?) ORDER BY id').bind(BASIC,PRO).all();
  const queryRuns=DB=>DB.prepare('SELECT job_id,user_id,status,attempts,search_started,model_started,length(result) AS result_chars,error FROM ai_job_runs WHERE user_id IN (?,?) ORDER BY job_id').bind(BASIC,PRO).all();
  const due=Math.floor(runAt/1000);
  const schedule=JSON.stringify({frequency:'daily',time:new Date(runAt).toISOString().slice(11,16),timezone:'UTC'});
  const noRetry={retries:{limit:0,delay:'1 second'},timeout:'3 minutes'};
  function exactFixtures(rows){
    return rows.length===FIXTURES.length&&FIXTURES.every(f=>rows.some(r=>r.id===f.id&&r.user_id===f.user&&r.prompt===f.prompt&&r.kind==='daily'&&r.status===f.status&&r.next_run_at===due&&r.schedule_json===schedule));
  }
  await step.do('seed_isolated_multi_user_fixtures',noRetry,async()=>{
    const DB=db();
    if((await queryRuns(DB)).results.length)throw Error('multi_pilot_prior_runs');
    const existing=(await queryJobs(DB)).results;
    if(existing.length===0){
      await DB.batch(FIXTURES.map(f=>DB.prepare('INSERT INTO ai_jobs(id,user_id,prompt,kind,status,next_run_at,schedule_json) VALUES(?,?,?,\'daily\',?,?,?)').bind(f.id,f.user,f.prompt,f.status,due,schedule)));
    }
    if(!exactFixtures((await queryJobs(DB)).results))throw Error('multi_pilot_fixture_mismatch');
    return {seeded:3};
  });
  await step.sleepUntil('wait_for_due_time',new Date(runAt));
  return step.do('execute_two_scoped_users',noRetry,async()=>{
    if(!guarded(env)||clock()<runAt||clock()>=expiresAt)throw Error('multi_pilot_expired');
    const DB=db();
    if(!exactFixtures((await queryJobs(DB)).results)||(await queryRuns(DB)).results.length)throw Error('multi_pilot_fixture_mismatch');
    try {
      await execute({...env,DB},{now:Math.floor(clock()/1000),resolvePlan,userIds:[BASIC,PRO]});
      const rows=(await queryRuns(DB)).results;
      const jobs=(await queryJobs(DB)).results;
      if(rows.length!==2||!FIXTURES.filter(f=>f.status==='active').every(f=>rows.some(r=>r.job_id===f.id&&r.user_id===f.user&&r.status==='succeeded'&&r.attempts===1&&r.model_started===1&&r.search_started===0&&r.result_chars>0))||
         !FIXTURES.filter(f=>f.status==='active').every(f=>jobs.some(j=>j.id===f.id&&j.status==='active'&&j.next_run_at>Math.floor(clock()/1000)))||
         !jobs.some(j=>j.id==='bor-ai-multi-basic-paused-v1'&&j.status==='paused'))throw Error('multi_pilot_result_unverified');
      return {status:'succeeded',users:2,runs:2,pausedSkipped:true,recurrenceAdvanced:true};
    }finally{
      // Preserve evidence but stop both synthetic recurring tasks after their first run.
      await DB.batch(FIXTURES.filter(f=>f.status==='active').map(f=>DB.prepare("UPDATE ai_jobs SET status='paused' WHERE id=? AND user_id=? AND status='active'").bind(f.id,f.user)));
    }
  });
}
