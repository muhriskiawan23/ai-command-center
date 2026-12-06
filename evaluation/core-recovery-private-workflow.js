// VALIDATION ONLY. Never merge or deploy as an app Worker.
import {WorkflowEntrypoint} from 'cloudflare:workers';
import {handleCoreRecoveryPilot} from '../src/core/task-recovery-pilot-route.js';
import {sha256Hex} from '../src/http.js';
const owner='synthetic-recovery-owner',other='synthetic-recovery-other';
const origin='https://v3-staging.getborai.com';
const target=Object.freeze({workspaceId:'synthetic-recovery-workspace',taskId:'synthetic-recovery-task',expectedRevision:2});
const expectedBody={version:1,status:'terminal_usage_observed',providerStatus:'cancelled',budget:'held',authorization:'not_granted'};
const names=['owner','foreign-owner','wrong-host','stale-revision','revoked-session','disabled','rate-limited','wrong-response'];
const token=()=>btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
async function summary(db){
 const r=await db.prepare("SELECT (SELECT count(*) FROM users) users,(SELECT count(*) FROM sessions) sessions,(SELECT count(*) FROM core_task_budget_reservations WHERE reserved_micro_usd=10) held,(SELECT count(*) FROM daily_usage WHERE units=10) counters,(SELECT count(*) FROM core_task_budget_settlements) settlements,(SELECT count(*) FROM core_task_outbox) outbox").first();
 if(!r||r.users!==2||r.sessions!==0||r.held!==1||r.counters!==4||r.settlements!==0||r.outbox!==2)throw Error('fixture_state_mismatch');
 return r;
}
async function scenario(db,name){
 await summary(db);
 const cookie=token(),hash=await sha256Hex(cookie),now=Math.floor(Date.now()/1000);
 let reads=0,limiter=0,mockCalls=0,sqlMs=0;
 const guarded={prepare(sql){if(!/^SELECT\b/i.test(sql))throw Error('read_only');return {bind(...args){const stmt=db.prepare(sql).bind(...args);const run=async()=>{reads++;const r=await stmt.all();sqlMs+=r.meta?.duration||0;return r;};return {all:run,first:async()=>(await run()).results?.[0]??null};}};}};
 const env={DB:guarded,USAGE_SALT:'fixture-salt-recovery-v1',BOR_CORE_RECOVERY_PILOT_ENABLED:name==='disabled'?'false':'true',BOR_CORE_OPENAI_RECOVERY_READ_ENABLED:'true',BOR_CORE_RECOVERY_PILOT_OWNER_ID:owner,BOR_CORE_OPENAI_RECOVERY_PROJECT_ID:'proj_fixture',BOR_CORE_OPENAI_RECOVERY_READ_KEY:'fixture-not-a-real-key',CHAT_LIMITER:{async limit(){limiter++;return {success:name!=='rate-limited'};}}};
 const fake=async(url,init)=>{mockCalls++;if(url!=='https://api.openai.com/v1/responses/resp_fixture'||init.method!=='GET'||init.headers['OpenAI-Project']!=='proj_fixture')throw Error('unexpected_mock_target');return Response.json({object:'response',id:name==='wrong-response'?'resp_other':'resp_fixture',model:'fixture-luna',status:'cancelled',metadata:{bor_dispatch_correlation:'b'.repeat(64)},usage:{input_tokens:3,output_tokens:1,total_tokens:4},output:['synthetic only']});};
 try{
  if(name!=='revoked-session')await db.prepare('INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)').bind(hash,name==='foreign-owner'?other:owner,now-1,now+120).run();
  const host=name==='wrong-host'?'https://app.getborai.com':origin;
  const body=name==='stale-revision'?{...target,expectedRevision:3}:target;
  const request=new Request(host+'/api/core/tasks/recovery-pilot',{method:'POST',headers:{Origin:host,Cookie:'__Host-borai_session='+cookie,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const result=await handleCoreRecoveryPilot(request,env,{fetchImpl:fake});
  const response=await result.json(),expected=name==='owner'?200:name==='rate-limited'?429:404;
  const narrow=name!=='owner'||JSON.stringify(response)===JSON.stringify(expectedBody);
  const expectedMocks=name==='owner'||name==='wrong-response'?1:0;
  const pass=result.status===expected&&narrow&&mockCalls===expectedMocks&&reads<=11&&(name!=='wrong-host'&&name!=='disabled'||reads===0&&limiter===0)&&(name!=='foreign-owner'||limiter===0);
  return {name,http:result.status,pass,dbReads:reads,mockCalls,limiter,sqlMs};
 }finally{await db.prepare('DELETE FROM sessions WHERE token_hash=?').bind(hash).run();await summary(db);}
}
export class CoreRecoveryPrivateQa extends WorkflowEntrypoint {
 async run(event,step){
  const payload=typeof event.payload==='string'?event.payload:JSON.stringify(event.payload);
  if(event.instanceId!=='bor-core-recovery-qa-20261207-v2-once'||payload!=='{"scope":"synthetic-recovery-only"}')throw Error('instance_not_authorized');
  const records=[];
  for(const name of names)records.push(await step.do(name,{retries:{limit:0,delay:'1 second'},timeout:'1 minute'},()=>scenario(this.env.DB,name)));
  return {version:1,scope:'private-workflow-native-d1-mock-provider',allPassed:records.every(r=>r.pass),records};
 }
}
// No public QA route, no scheduled handler, no provider credentials.
export default {fetch(){return new Response('Not found',{status:404,headers:{'Cache-Control':'no-store'}});}};
