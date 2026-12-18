// Explicit local-only native Workerd/D1 probe. No deployment, remote bindings,
// secrets, AI APIs, or existing project configuration. Do not add to default CI.
import test from 'node:test';
import assert from 'node:assert/strict';
import {seedNativeSignedCommercialGrant} from './native-signed-commercial-grant.mjs';
import {BOR_OFFICIAL_EFFECTIVE_AT_MS} from '../../src/official-plan-catalog.js';
import {createNativeAgentCommercialCancellation} from '../../evaluation/core-agent-commercial-cancellation-native.js';
import {createNativeAgentCommercialCoordinator} from '../../evaluation/core-agent-commercial-coordination-native.js';
import {createNativeAgentCommercialSettlement} from '../../evaluation/core-agent-commercial-settlement-native.js';
import {createCoreOpenAIUsageVerifier} from '../../src/core/openai-agent-usage.js';
import {createNativeCommercialHoldVerifier} from '../../evaluation/core-agent-commercial-dispatch-fence.js';
import {createCommercialOpenAIAgentAdapter} from '../../src/core/agent-commercial-execution-adapter.js';
import {createCommercialAgentHoldVerifier} from '../../src/core/agent-commercial-hold-verifier.js';
import {createCommercialAgentReservationCoordinator} from '../../src/core/agent-commercial-reservation.js';
import {createCommercialAgentSettlement} from '../../src/core/agent-commercial-settlement.js';
import {createCommercialAgentLifecycle} from '../../src/core/agent-commercial-lifecycle.js';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createTaskState,applyTaskEvent} from '../../src/core/task-state.js';
import {createCoreRegistry} from '../../src/core/registry.js';
import {agentApprovalProposalDigest,agentApprovalSnapshotDigest} from '../../evaluation/core-approval.js';
import {createD1AgentRun,agentFixtureDigests,agentFixtureReceiptRef,createD1AgentFixtureVerifier,agentExternalDigests,agentExternalReceiptRef} from '../../evaluation/core-d1-agent-run.js';
import {createD1AgentBudget,agentBudgetOperationKey} from '../../evaluation/core-d1-agent-budget.js';
import {agentMeteredAcceptanceDigest} from '../../evaluation/core-d1-agent-metered.js';
import {deriveAgentQaProposal,AGENT_QA_ORIGIN,AGENT_QA_PATH} from '../../evaluation/core-agent-qa-route.js';
import qaWorker from '../../evaluation/core-agent-qa-application-worker.mjs';

const path=process.argv[2];
if(!path||path.startsWith('-'))throw Error('Pass an installed local Wrangler module path; no automatic download');
const {getPlatformProxy,unstable_splitSqlQuery}=await import(pathToFileURL(resolve(path)));
const root=new URL('../../',import.meta.url);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const sha=x=>createHash('sha256').update(x).digest('hex');
const common=['evaluation/core-workspace-schema.sql','evaluation/core-task-journal.sql','evaluation/core-task-outbox.sql','evaluation/core-approval.sql','evaluation/core-agent-effect.sql','evaluation/core-agent-fixture-effect.sql','evaluation/core-agent-external-claims.sql','evaluation/core-agent-qa-control.sql'];
const budgetSchemas=['migrations/0002_daily_usage.sql','evaluation/core-task-budget-reservation.sql','evaluation/core-agent-budget-bindings.sql'];
const where='user_id=? AND workspace_id=? AND task_id=?';
const run=(db,sql,...args)=>db.prepare(sql).bind(...args).run();
const one=(db,sql,...args)=>db.prepare(sql).bind(...args).first();
async function fresh(t,metered=false,split=false,fullCommercial=false){
 const dir=await mkdtemp(join(tmpdir(),'bor-agent-native-'));
 let proxy;
 t.after(async()=>{try{await proxy?.dispose()}finally{await rm(dir,{recursive:true,force:true})}});
 const configPath=join(dir,'wrangler.json');
 await writeFile(configPath,JSON.stringify({name:'bor-agent-native-local',compatibility_date:'2026-11-23',
  d1_databases:[{binding:'DB',database_name:'bor-agent-native-local',database_id:randomUUID(),remote:false},...(split?[{binding:'COMMERCIAL',database_name:'bor-commercial-native-local',database_id:randomUUID(),remote:false}]:[])]}));
 proxy=await getPlatformProxy({configPath,persist:false,remoteBindings:false,envFiles:[]});
 const db=proxy.env.DB;
 assert.ok(db?.prepare&&db?.batch,'native D1 unavailable');
 const schemas=await Promise.all([...common,...(metered?(split?[budgetSchemas[0]]:budgetSchemas):[])].map(f=>readFile(new URL(f,root),'utf8')));
 const sql=unstable_splitSqlQuery(['CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL);',...schemas].join('\n'));
 const installed=await db.batch(sql.map(s=>db.prepare(s)));
 assert.ok(installed.every(x=>x.success===true));
 if(split){
  const commercial=proxy.env.COMMERCIAL;
  // Use the exact reviewed additive candidate, not an older partial schema.
  const appSql=await readFile(new URL('evaluation/reconciliation/core-agent-additive-migration-candidate.sql',root),'utf8');
  const defs=appSql.replace(/^--.*$/gm,'').trim().split(/;\s*(?=CREATE\s|$)/i).map(s=>s.trim()).filter(Boolean).map(sql=>({name:sql.match(/^CREATE\s+(?:TABLE|INDEX|TRIGGER)\s+(?:IF NOT EXISTS\s+)?(\w+)/i)?.[1],sql}));
  assert.equal(defs.length,46);assert.ok(defs.every(d=>d.name));
  const norm=s=>s.replace(/\bIF NOT EXISTS\b/gi,'').replace(/\s+/g,'').replace(/;$/,'');
  const before=(await db.prepare('SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL').all()).results;
  const existing=new Map(before.map(x=>[x.name,x.sql]));
  const missing=defs.filter(d=>!existing.has(d.name));
  for(const d of defs.filter(d=>existing.has(d.name)))assert.equal(norm(existing.get(d.name)),norm(d.sql),d.name);
  // This native baseline already contains policies, observations and external claims.
  assert.deepEqual(defs.filter(d=>existing.has(d.name)).map(d=>d.name).sort(),['core_agent_effect_observations','core_agent_external_claims','core_task_budget_policies']);
  assert.equal(missing.length,43);
  const applied=await db.batch(missing.map(d=>db.prepare(d.sql)));
  assert.ok(applied.every(x=>x.success===true));
  const after=new Map((await db.prepare('SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL').all()).results.map(x=>[x.name,x.sql]));
  for(const d of defs)assert.equal(norm(after.get(d.name)),norm(d.sql),d.name);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[]);
  const names=['dana-production-review-inbox','dana-production-settlement','dana-production-invoice','dana-review-commercial-ledger','dana-ledger-reversal-fence','dana-unpaid-closure','dana-review-metering'];
  const commercialSql=fullCommercial?await readFile(new URL('commercial/billing/migrations/0001_dana_commercial.sql',root),'utf8'):(await Promise.all(names.map(n=>readFile(new URL('evaluation/'+n+'.sql',root),'utf8')))).join('\n');
  await commercial.batch(unstable_splitSqlQuery(commercialSql).map(x=>commercial.prepare(x)));
  const fixtureId=sha(randomUUID());
  await db.batch([db.prepare('CREATE TABLE bor_native_agent_fixture(id INTEGER PRIMARY KEY CHECK(id=1),fixture_id TEXT NOT NULL)'),db.prepare('INSERT INTO bor_native_agent_fixture VALUES(1,?)').bind(fixtureId)]);
  await commercial.batch([commercial.prepare('CREATE TABLE bor_native_commercial_fixture(id INTEGER PRIMARY KEY CHECK(id=1),fixture_id TEXT NOT NULL)'),commercial.prepare('INSERT INTO bor_native_commercial_fixture VALUES(1,?)').bind(fixtureId)]);
  return {db,commercial,fixtureId};
 }
 return db;
}
let count=0;
async function seed(db,{metered=false,qa=false,split=false,fullCommercial=false}={}){
 const i=++count,userId=split?String(111111+i):'agent-qa-user'+i,workspaceId='w'+i,taskId='t'+i,scope={userId,workspaceId,taskId},keys=[userId,workspaceId,taskId];
 const token='a'.repeat(40)+String(i).padStart(3,'0'),sessionHash=sha(token),at=Math.floor(Date.now()/1000);
 const stepId=qa?'fixture':'s1',action=metered?'agent.external.fixture_write':'agent.fixture_write';
 const steps=[{id:stepId,capability:'agent',action,dependsOn:[]}];
 const events=[{taskId,expectedRevision:0,type:'wait_for_approval',stepId},{taskId,expectedRevision:1,type:'approval_observed',stepId,approvalRef:'approval1'}];
 let state=createTaskState(taskId,{steps});
 for(const e of events)state=applyTaskEvent(state,e);
 // The signed commercial invoice fixture must start after the approved catalog
 // becomes effective. Round to an exact second for DANA SNAP timestamps.
 let now=qa?Date.now():fullCommercial?Math.ceil(BOR_OFFICIAL_EFFECTIVE_AT_MS/1000)*1000+60000:Date.UTC(2026,11,4,12,0);
 let proposal={...scope,stepId,action,expectedRevision:2,snapshotDigest:agentApprovalSnapshotDigest(state),runId:'run1',admissionRef:'admit1'};
 if(qa)proposal=await deriveAgentQaProposal(scope,state);
 else if(metered){Object.assign(proposal,agentExternalDigests(action,'fixture-adapter','target','write-marker'));proposal.admissionRef=agentBudgetOperationKey(proposal);}
 else Object.assign(proposal,agentFixtureDigests(proposal));
 const proposalDigest=agentApprovalProposalDigest(proposal);
 const policyDigest=hash(['core-journal-budget-plan-v1',steps]),costsJson=JSON.stringify([[stepId,20]]);
 await db.batch([
  db.prepare('INSERT INTO users VALUES(?)').bind(userId),
  db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').bind(sessionHash,userId,Math.min(at,Math.floor(now/1000))-1,Math.max(at,Math.floor(now/1000))+600),
  db.prepare('INSERT INTO core_workspaces VALUES(?,?,?,?)').bind(workspaceId,userId,'Synthetic',at),
  db.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,?)').bind(taskId,userId,workspaceId,'req'+i,at),
  db.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,?)').bind(...keys,JSON.stringify(steps),2),
  ...events.map((e,j)=>db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)').bind(...keys,j+1,'seed'+j,JSON.stringify(e))),
  db.prepare('INSERT INTO core_action_approvals(user_id,workspace_id,task_id,approval_id,proposal_digest,issued_at,expires_at) VALUES(?,?,?,?,?,?,?)').bind(...keys,'approval1',proposalDigest,now-1000,now+300000),
  ...(metered?[db.prepare('INSERT INTO core_task_budget_policies VALUES(?,?,?,?,?,?)').bind(...keys,policyDigest,costsJson,hash(['core-journal-budget-policy-v1',...keys,policyDigest,costsJson]))]:[]),
  ...(qa?[db.prepare("INSERT INTO core_agent_qa_control VALUES(1,?,'armed',?)").bind(userId,at+600)]:[])
 ]);
 const auth=Object.freeze({session:Object.freeze({id:userId}),sessionHash});
 const start={workspaceId,taskId,approvalId:'approval1',proposal,eventId:'start1'};
 const target={...start,eventId:'finish1',expectedRevision:3,receiptRef:metered?agentExternalReceiptRef(proposal,'fixture-adapter'):agentFixtureReceiptRef(proposal),targetBytes:'target',actionBytes:'write-marker'};
 return {scope,keys,auth,start,target,token,clock:()=>now,advance:ms=>now+=ms,
  revision:async()=>(await one(db,'SELECT revision FROM core_task_journals WHERE '+where,...keys)).revision};
}
const runner=(db,f)=>createD1AgentRun(db,{clock:f.clock,leaseMs:60000,verifyEffect:createD1AgentFixtureVerifier(db,{clock:f.clock})});
async function observe(db,f,r){
 await r.start(f.auth,f.start);await r.executeFixture(f.auth,f.target);
 const proof=await r.recordVerifiedEvidence(f.auth,f.target);
 assert.equal(proof.status,'effect_recorded');
 return {...f.target,observationDigest:proof.observationDigest};
}

test('native local D1: duplicate start, fixture execution and verified completion',async t=>{
 const db=await fresh(t),f=await seed(db),r=runner(db,f);
 const starts=await Promise.allSettled([r.start(f.auth,f.start),r.start(f.auth,{...f.start,eventId:'start2'})]);
 assert.equal(starts.filter(x=>x.status==='fulfilled').length,1);
 assert.equal((await r.recordVerifiedEvidence(f.auth,f.target)).status,'evidence_unavailable');
 const executions=await Promise.allSettled([r.executeFixture(f.auth,f.target),r.executeFixture(f.auth,f.target)]);
 assert.equal(executions.filter(x=>x.status==='fulfilled').length,1);
 const proof=await r.recordVerifiedEvidence(f.auth,f.target);assert.equal(proof.status,'effect_recorded');
 const target={...f.target,observationDigest:proof.observationDigest};
 const finishes=await Promise.allSettled([r.finishVerified(f.auth,target),r.finishVerified(f.auth,{...target,eventId:'finish2'})]);
 assert.equal(finishes.filter(x=>x.status==='fulfilled').length,1);
 assert.equal(await f.revision(),4);
 assert.equal((await one(db,'SELECT finalized_revision FROM core_agent_effect_observations WHERE '+where,...f.keys)).finalized_revision,4);
 assert.equal((await one(db,'SELECT count(*) n FROM core_task_outbox WHERE '+where,...f.keys)).n,4);
});
test('native local D1: failed finish batch rolls back journal, outbox and observation',async t=>{
 const db=await fresh(t),f=await seed(db),r=runner(db,f),target=await observe(db,f,r);
 await db.prepare("CREATE TRIGGER reject_native_finish BEFORE UPDATE OF finalized_revision ON core_agent_effect_observations BEGIN SELECT RAISE(ABORT,'native fixture finish failure'); END").run();
 await assert.rejects(r.finishVerified(f.auth,target));
 assert.equal(await f.revision(),3);
 assert.equal((await one(db,'SELECT finalized_revision FROM core_agent_effect_observations WHERE '+where,...f.keys)).finalized_revision,null);
 assert.equal((await one(db,'SELECT count(*) n FROM core_task_outbox WHERE '+where,...f.keys)).n,3);
 await db.prepare('DROP TRIGGER reject_native_finish').run();
 await run(db,'DELETE FROM sessions WHERE token_hash=?',f.auth.sessionHash);
 await assert.rejects(r.finishVerified(f.auth,target));assert.equal(await f.revision(),3);
});
test('native local D1: interrupted run is held for reconciliation and cannot restart',async t=>{
 const db=await fresh(t),f=await seed(db),r=runner(db,f);
 await r.start(f.auth,f.start);await r.executeFixture(f.auth,f.target);
 f.advance(60000);
 assert.equal((await r.recoverInterrupted(f.scope)).status,'reconciliation_required');
 assert.equal(await f.revision(),4);
 assert.equal((await r.recoverInterrupted(f.scope)).status,'nothing_to_recover');
 await assert.rejects(r.executeFixture(f.auth,f.target));
});
test('native local D1: request-bound QA route uses dedicated database only',async t=>{
 const db=await fresh(t),f=await seed(db,{qa:true});
 const env={BOR_CORE_AGENT_QA_ENABLED:'true',BOR_CORE_AGENT_QA_OWNER_ID:f.scope.userId,BOR_AGENT_QA_DB:db,DB:{prepare(){assert.fail('main DB accessed');}},CHAT_LIMITER:{limit:async()=>({success:true})}};
 const req=(operation,expectedRevision)=>new Request(AGENT_QA_ORIGIN+AGENT_QA_PATH,{method:'POST',headers:{Origin:AGENT_QA_ORIGIN,'Content-Type':'application/json',Cookie:'__Host-borai_session='+f.token},body:JSON.stringify({workspaceId:f.scope.workspaceId,taskId:f.scope.taskId,operation,expectedRevision})});
 for(const [op,rev] of [['start',2],['execute',3],['observe',3],['finish',3]]){
  const result=await qaWorker.fetch(req(op,rev),env);
  assert.equal(result.status,200,op);
  if(op==='finish')assert.equal((await result.json()).task.status,'succeeded');
 }
 env.BOR_CORE_AGENT_QA_ENABLED='false';
 assert.equal((await qaWorker.fetch(req('status',4),env)).status,404);
});
const budgetEnv={USAGE_SALT:'native-synthetic',BOR_TEXT_PROVIDER_POOLS_ENABLED:'true',BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED:'true',
 BOR_TEXT_BACKUP_DAILY_USD_LIMIT:'0.0001',BOR_LUNA_TEXT_POOL_USER:'0.0001',BOR_LUNA_TEXT_POOL_GUEST:'0',BOR_LUNA_TEXT_POOL_OTHER:'0',
 BOR_LUNA_TEXT_POOL_USER_FIRST_COUNT:'2',BOR_LUNA_TEXT_POOL_USER_FIRST_USD:'0.00002',BOR_LUNA_TEXT_POOL_USER_ACCOUNT_USD:'0.00004'};
const pricing={rateVersion:'fixture-v1',rates:[1000000n,1000000n]};
function metered(db,f,requestId='resp_native_fixture'){
 const action=f.start.proposal.action,registry=createCoreRegistry([{key:action,effect:'write',dataClass:'public',permission:'fixture.write',inputSchemaId:'in',outputSchemaId:'out',maxCostMicroUsd:20}]);
 let calls=0;
 const budget=createD1AgentBudget(db,{registry,authorize:()=>true,quote:()=>({verified:true,standardTextOnly:true,provider:'openai',modelId:'fixture-luna',inputBound:6,outputBound:4}),
  clock:f.clock,budgetEnv,lunaModelId:'fixture-luna',...pricing});
 const runtime=createD1AgentRun(db,{clock:f.clock,leaseMs:60000,registry,authorizeExternal:()=>true,
  meteredConfig:{rehearsal:true,usageSalt:budgetEnv.USAGE_SALT,modelId:'fixture-luna',...pricing,
   verifyUsage:async b=>({...b,verified:true,final:true,allIn:true,standardTextOnly:true,providerStatus:'completed',response:{id:requestId,model:b.modelId,usage:{prompt_tokens:2,completion_tokens:1,total_tokens:3}}})},
  externalAdapters:[{action,adapterId:'fixture-adapter',invoke:async b=>{calls++;assert.equal(b.budget.reservedMicroUsd,10);return {accepted:true,receiptRef:b.receiptRef,providerRequestId:requestId,acceptanceDigest:agentMeteredAcceptanceDigest(b.proposalDigest,b.receiptRef,b.budget.modelId,requestId)};},
   verify:async b=>calls===1?{verified:true,bindingDigest:b.bindingDigest,receiptRef:b.receiptRef,effectDigest:'e'.repeat(64),observedAt:f.clock()}:null}]});
 return {budget,runtime,calls:()=>calls};
}
async function meteredEvidence(db,f,m){
 assert.equal((await m.budget.reserve(f.auth,f.start)).reservedMicroUsd,10);
 await m.runtime.start(f.auth,f.start);
 assert.equal((await m.runtime.executeExternal(f.auth,f.target)).status,'dispatch_acceptance_recorded');
 const proof=await m.runtime.recordVerifiedEvidence(f.auth,f.target);assert.equal(proof.status,'effect_recorded');
 return {...f.target,observationDigest:proof.observationDigest};
}
test('native local D1: metered reservation, atomic settlement and provider receipt replay guard',async t=>{
 const db=await fresh(t,true),f=await seed(db,{metered:true}),m=metered(db,f),target=await meteredEvidence(db,f,m);
 const before=(await db.prepare('SELECT * FROM daily_usage ORDER BY subject').all()).results;
 assert.equal(before.length,4);assert.ok(before.every(x=>x.units===10));
 await db.prepare("CREATE TRIGGER reject_native_settlement BEFORE INSERT ON core_task_budget_settlements BEGIN SELECT RAISE(ABORT,'native settlement failure'); END").run();
 await assert.rejects(m.runtime.finishVerified(f.auth,target));
 assert.deepEqual((await db.prepare('SELECT * FROM daily_usage ORDER BY subject').all()).results,before);
 assert.equal(await f.revision(),3);
 await db.prepare('DROP TRIGGER reject_native_settlement').run();
 const result=await m.runtime.finishVerified(f.auth,target);
 assert.equal(result.actualMicroUsd,3);assert.equal(result.budget,'settled');assert.equal(m.calls(),1);
 const claim=await one(db,'SELECT receipt_marker FROM core_task_budget_reservations WHERE '+where,...f.keys);
 assert.ok((await db.prepare('SELECT * FROM daily_usage').all()).results.every(x=>x.units===(x.subject===claim.receipt_marker?0:3)));
 const g=await seed(db,{metered:true}),other=metered(db,g),replay=await meteredEvidence(db,g,other);
 const held=(await db.prepare('SELECT * FROM daily_usage ORDER BY subject').all()).results;
 await assert.rejects(other.runtime.finishVerified(g.auth,replay));
 assert.deepEqual((await db.prepare('SELECT * FROM daily_usage ORDER BY subject').all()).results,held);
 assert.equal((await one(db,'SELECT count(*) n FROM core_task_budget_response_guard')).n,1);
});
test('native local D1: cancellation before start releases once without any adapter invocation',async t=>{
 const db=await fresh(t,true),f=await seed(db,{metered:true}),m=metered(db,f);
 await m.budget.reserve(f.auth,f.start);
 await m.runtime.cancel(f.auth,{...f.start,eventId:'cancel1',expectedRevision:2});
 const target={...f.start,expectedRevision:3};
 const first=await m.budget.releaseCancelled(f.auth,target),replay=await m.budget.releaseCancelled(f.auth,target);
 assert.deepEqual(first,replay);assert.equal(first.budget,'released');
 assert.ok((await db.prepare('SELECT * FROM daily_usage').all()).results.every(x=>x.units===0));assert.equal(m.calls(),0);
});

async function seedCommercial(db,commercial,f){
 const owner=f.scope.userId,p=f.start.proposal,op=p.admissionRef,proposalDigest=agentApprovalProposalDigest(p),at=f.clock(),invoice='native-term';
 const request='agent:'+hash(['commercial-agent-request-v1',op]);
 await run(commercial,'INSERT INTO dana_review_invoice VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?)',invoice,owner,'basic','attempt','merchant','client','hosted','official-20261209-v1',3990000,73381,500000,'18391',at,at+900000,null);
 await run(commercial,'UPDATE dana_review_invoice SET provider_reference=? WHERE invoice_id=?','reference',invoice);
 await run(commercial,'INSERT INTO dana_production_review_claim VALUES(?,?,?,?,?)','merchant','attempt','reference',invoice,73381);
 await run(commercial,'INSERT INTO dana_production_review_candidate VALUES(?,?,?,?,?)',invoice,'merchant','attempt','reference',JSON.stringify({invoiceId:invoice,ownerId:owner,merchantId:'merchant',clientId:'client',attemptId:'attempt',providerReference:'reference',sku:'basic',mode:'hosted',catalogVersion:'official-20261209-v1',amountIdr:73381,issuedMs:at,expiresMs:at+900000,paidAtMs:at,commercialEntitlement:false,authorization:'not_granted'}));
 await run(commercial,'INSERT INTO dana_review_settlement VALUES(?,?,?,?,?)',invoice,'merchant','reference',owner,'basic');
 await run(commercial,'INSERT INTO dana_review_grant VALUES(?,?,?,?,?,?)',invoice,owner,500000,at,at+2592000000,at);
 return {request,invoice,owner,op};
}
for(const fullCommercial of [false,true])test('native local two D1 bindings ('+(fullCommercial?'actual commercial migration':'review schema')+'): exact commercial hold, bounded dispatch and guarded finish with debit replay protection',async t=>{
 const {db,commercial,fixtureId}=await fresh(t,true,true,fullCommercial),f=await seed(db,{metered:true,split:true,fullCommercial}),action=f.start.proposal.action;
 const registry=createCoreRegistry([{key:action,effect:'write',dataClass:'public',permission:'fixture.write',inputSchemaId:'in',outputSchemaId:'out',maxCostMicroUsd:20}]);
 const budget=createD1AgentBudget(db,{registry,authorize:()=>true,quote:()=>({verified:true,standardTextOnly:true,provider:'openai',modelId:'fixture-luna',inputBound:6,outputBound:4}),clock:f.clock,budgetEnv,lunaModelId:'fixture-luna',...pricing});
 const requestId='resp_native_split_fixture';let sends=0,gets=0,correlation=null;
 const env={DB:db,DANA_COMMERCIAL_DB:commercial,DANA_COMMERCIAL_MODE:'production-authorized-v1',BOR_CORE_AGENT_COMMERCIAL_PILOT_ENABLED:'true',BOR_CORE_AGENT_COMMERCIAL_PILOT_OWNER_ID:f.scope.userId,DANA_PRODUCTION_MERCHANT_ID:'merchant',DANA_PRODUCTION_CLIENT_ID:'client',BOR_OPENAI_BOUNDED_RESPONSES_ENABLED:'true',BOR_OPENAI_AGENTS_API_KEY:'synthetic-only',
  BOR_OPENAI_BOUNDED_RESPONSES_PROJECT:'proj_fixture',BOR_OPENAI_BOUNDED_RESPONSES_MODEL:'fixture-luna'};
 const providerResponse=()=>Response.json({object:'response',id:requestId,model:'fixture-luna',status:'completed',service_tier:'default',metadata:{bor_dispatch_correlation:correlation},tools:[],output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Synthetic answer'}]}],usage:{input_tokens:2,output_tokens:1,total_tokens:3}});
 const ownerBound=b=>b.scope.userId===f.scope.userId&&b.scope.workspaceId===f.scope.workspaceId&&b.scope.taskId===f.scope.taskId&&b.runId===f.start.proposal.runId;
 const verifyUsage=createCoreOpenAIUsageVerifier(env,{authorize:async b=>ownerBound(b),
  attestTariff:async (b,p)=>b.rateVersion==='fixture-v1'&&b.modelId==='fixture-luna'&&p.reservedMicroUsd===10,
  fetchImpl:async(url,init)=>{gets++;assert.equal(init.method,'GET');assert.equal(url,'https://api.openai.com/v1/responses/'+requestId);return providerResponse();}});
 const verifyHold=fullCommercial?createCommercialAgentHoldVerifier(env,{clock:f.clock}):createNativeCommercialHoldVerifier(commercial,{rehearsal:true,clock:f.clock});
 const adapter=createCommercialOpenAIAgentAdapter(env,{auth:f.auth,action,adapterId:'fixture-adapter',clock:f.clock,
  tariff:{model:'fixture-luna',version:'fixture-v1',inputRate:1000000,outputRate:1000000},authorize:async b=>ownerBound(b),verifyHold,
  fetchImpl:async(url,init)=>{
   if(init.method==='GET'){assert.equal(url,'https://api.openai.com/v1/responses/'+requestId);return providerResponse();}
   if(url.endsWith('/input_tokens'))return Response.json({object:'response.input_tokens',input_tokens:6});
   assert.equal(url,'https://api.openai.com/v1/responses');sends++;correlation=JSON.parse(init.body).metadata.bor_dispatch_correlation;return providerResponse();
  }});
 const runtime=createD1AgentRun(db,{clock:f.clock,leaseMs:60000,registry,authorizeExternal:()=>true,
 meteredConfig:{rehearsal:true,usageSalt:budgetEnv.USAGE_SALT,modelId:'fixture-luna',...pricing,splitCommercial:true,verifyCommercialHold:verifyHold,
 verifyUsage},
 externalAdapters:[adapter]});
 await budget.reserve(f.auth,f.start);
 await assert.rejects(runtime.start(f.auth,f.start),/agent_commercial_hold_required/);
 const h=fullCommercial?await seedNativeSignedCommercialGrant(commercial,{owner:f.scope.userId,clock:f.clock}):await seedCommercial(db,commercial,f),p=f.start.proposal,coordTarget={workspaceId:p.workspaceId,taskId:p.taskId,runId:p.runId,operationKey:p.admissionRef,proposalDigest:agentApprovalProposalDigest(p)};
 const tariff={model:'fixture-luna',version:'fixture-v1',inputRate:1000000,outputRate:1000000};
 const coordinator=fullCommercial?createCommercialAgentReservationCoordinator(env,{tariff,clock:f.clock,authorize:async (auth,target)=>auth===f.auth&&Object.keys(coordTarget).every(k=>target[k]===coordTarget[k])}):createNativeAgentCommercialCoordinator({app:db,commercial,rehearsal:true,fixtureId,clock:f.clock,lotSchema:'review',tariff});
 await db.prepare("CREATE TRIGGER reject_native_hold_pin BEFORE INSERT ON core_agent_commercial_hold_pins BEGIN SELECT RAISE(ABORT,'pin fault'); END").run();
 const initialHolds=await Promise.all(Array.from({length:3},()=>coordinator.reserve(f.auth,coordTarget)));
 assert.ok(initialHolds.every(r=>r.status==='review_required'));
 assert.equal((await one(commercial,'SELECT count(*) n FROM dana_review_meter_hold')).n,1);
 assert.equal((await one(commercial,'SELECT held_units FROM dana_review_meter_balance')).held_units,10);
 await db.prepare('DROP TRIGGER reject_native_hold_pin').run();
 const parallelHolds=await Promise.all(Array.from({length:3},()=>coordinator.reserve(f.auth,coordTarget)));
 assert.ok(parallelHolds.every(r=>r.status==='hold_confirmed'));
 assert.equal((await one(commercial,'SELECT count(*) n FROM dana_review_meter_hold')).n,1);
 await runtime.start(f.auth,f.start);assert.equal((await runtime.executeExternal(f.auth,f.target)).status,'dispatch_acceptance_recorded');
 const observed=await runtime.recordVerifiedEvidence(f.auth,f.target);assert.equal(observed.status,'effect_recorded');
 const finish={...f.target,observationDigest:observed.observationDigest};
 await assert.rejects(runtime.finishVerified(f.auth,finish),/agent_commercial_ack_required/);
 const r=await one(db,'SELECT * FROM core_task_budget_reservations WHERE '+where,...f.keys),pin=await one(db,'SELECT * FROM core_agent_response_pins WHERE '+where,...f.keys),o=await one(db,'SELECT * FROM core_agent_effect_observations WHERE '+where,...f.keys);
 const settlement=fullCommercial?createCommercialAgentSettlement(env,{tariff,clock:f.clock,authorize:async (auth,target)=>auth===f.auth&&Object.keys(coordTarget).every(k=>target[k]===coordTarget[k]),fetchImpl:async(url,init)=>{gets++;assert.equal(init.method,'GET');assert.equal(url,'https://api.openai.com/v1/responses/'+requestId);return providerResponse();}}):createNativeAgentCommercialSettlement({app:db,commercial,rehearsal:true,fixtureId,projectRef:'proj_fixture',clock:f.clock,lotSchema:fullCommercial?'commercial-v1':'review',verifyUsage:async req=>{
  const proof=await verifyUsage({scope:f.scope,runId:p.runId,proposalDigest:coordTarget.proposalDigest,receiptRef:f.target.receiptRef,operationKey:p.admissionRef,pricingDigest:r.pricing_digest,budgetBindingDigest:r.binding_digest,rateVersion:r.rate_version,modelId:r.model_id,inputBound:6,outputBound:4,acceptanceDigest:pin.acceptance_digest,observationDigest:o.observation_digest,bindingDigest:o.binding_digest});
  return proof?{...req,verified:proof.verified,final:proof.final,allIn:proof.allIn,standardTextOnly:proof.standardTextOnly,providerStatus:proof.providerStatus,response:proof.response}:null;
 }});
 await commercial.prepare("CREATE TRIGGER reject_native_debit BEFORE INSERT ON dana_review_usage BEGIN SELECT RAISE(ABORT,'debit fault'); END").run();
 assert.equal((await settlement.settle(f.auth,coordTarget)).status,'review_required');
 assert.equal((await one(commercial,'SELECT held_units FROM dana_review_meter_balance')).held_units,10);
 await commercial.prepare('DROP TRIGGER reject_native_debit').run();
 await db.prepare("CREATE TRIGGER reject_native_ack BEFORE INSERT ON core_agent_commercial_settlement_acks BEGIN SELECT RAISE(ABORT,'ack fault'); END").run();
 const initialDebits=await Promise.all(Array.from({length:3},()=>settlement.settle(f.auth,coordTarget)));
 assert.ok(initialDebits.every(r=>r.status==='review_required'));
 assert.equal((await one(commercial,'SELECT count(*) n FROM dana_review_meter_outcome')).n,1);
 assert.equal((await one(commercial,'SELECT spent_units FROM dana_review_meter_balance')).spent_units,3);
 await db.prepare('DROP TRIGGER reject_native_ack').run();
 const parallelAcks=await Promise.all(Array.from({length:3},()=>settlement.settle(f.auth,coordTarget)));
 assert.ok(parallelAcks.every(r=>r.status==='outcome_confirmed'));
 assert.equal(gets,2);
 await db.prepare("CREATE TRIGGER reject_native_split_finish BEFORE INSERT ON core_task_budget_completions BEGIN SELECT RAISE(ABORT,'native split finish failure'); END").run();
 await assert.rejects(runtime.finishVerified(f.auth,finish));
 assert.equal(await f.revision(),3);assert.equal((await one(commercial,'SELECT spent_units FROM dana_review_meter_balance')).spent_units,3);
 await db.prepare('DROP TRIGGER reject_native_split_finish').run();
 assert.equal((await runtime.finishVerified(f.auth,finish)).actualMicroUsd,3);assert.equal(await f.revision(),4);assert.equal(sends,1);assert.equal(gets,4);
 assert.equal((await one(commercial,'SELECT count(*) n FROM dana_review_meter_outcome')).n,1);
 await assert.rejects(runtime.finishVerified(f.auth,finish));
});

test('native split cancellation: late intent denied and zero-charge release recovers exact acknowledgement',async t=>{
 for(const held of [false,true]){
  const {db,commercial,fixtureId}=await fresh(t,true,true),f=await seed(db,{metered:true,split:true}),m=metered(db,f),p=f.start.proposal;
  const target={workspaceId:p.workspaceId,taskId:p.taskId,runId:p.runId,operationKey:p.admissionRef,proposalDigest:agentApprovalProposalDigest(p)};
  await m.budget.reserve(f.auth,f.start);
  await seedCommercial(db,commercial,f);
  const coordinator=createNativeAgentCommercialCoordinator({app:db,commercial,rehearsal:true,fixtureId,clock:f.clock,tariff:{model:'fixture-luna',version:'fixture-v1',inputRate:1000000,outputRate:1000000}});
  if(held)assert.equal((await coordinator.reserve(f.auth,target)).status,'hold_confirmed');
  await m.runtime.cancel(f.auth,{...f.start,eventId:'cancel1',expectedRevision:2});
  const cancel={...f.start,expectedRevision:3};
  if(held){
   await assert.rejects(m.budget.releaseCancelled(f.auth,cancel),/commercial_cancellation_reconciliation_required/);
   assert.ok((await db.prepare('SELECT units FROM daily_usage').all()).results.every(x=>x.units===10));
   assert.equal((await one(commercial,'SELECT held_units FROM dana_review_meter_balance')).held_units,10);
   const cancellation=createNativeAgentCommercialCancellation({app:db,commercial,rehearsal:true,fixtureId,clock:f.clock});
   await db.prepare("CREATE TRIGGER reject_cancel_ack BEFORE INSERT ON core_agent_commercial_cancel_acks BEGIN SELECT RAISE(ABORT,'cancel acknowledgement fault'); END").run();
   assert.equal((await cancellation.release(f.auth,cancel)).status,'review_required');
   assert.equal((await one(commercial,'SELECT held_units FROM dana_review_meter_balance')).held_units,0);
   assert.equal((await one(commercial,'SELECT count(*) n FROM dana_review_meter_outcome')).n,1);
   await assert.rejects(m.budget.releaseCancelled(f.auth,cancel),/commercial_cancellation_reconciliation_required/);
   assert.ok((await db.prepare('SELECT units FROM daily_usage').all()).results.every(x=>x.units===10));
   await db.prepare('DROP TRIGGER reject_cancel_ack').run();
   const recovered=await Promise.all(Array.from({length:3},()=>cancellation.release(f.auth,cancel)));
   assert.ok(recovered.every(x=>x.status==='no_charge_confirmed'));
   assert.equal((await m.budget.releaseCancelled(f.auth,cancel)).budget,'released');
   assert.equal((await m.budget.releaseCancelled(f.auth,cancel)).budget,'released');
   assert.ok((await db.prepare('SELECT units FROM daily_usage').all()).results.every(x=>x.units===0));
   assert.equal((await one(commercial,'SELECT count(*) n FROM dana_review_meter_outcome')).n,1);
   assert.equal((await one(commercial,'SELECT count(*) n FROM dana_review_usage')).n,0);
  }else{
   assert.equal((await m.budget.releaseCancelled(f.auth,cancel)).budget,'released');
   assert.ok((await db.prepare('SELECT units FROM daily_usage').all()).results.every(x=>x.units===0));
   await assert.rejects(run(db,'INSERT INTO core_agent_commercial_intents VALUES(?,?,?,?,?,?,?,?,?)',p.admissionRef,...f.keys,p.runId,'agent:'+hash(['commercial-agent-request-v1',p.admissionRef]),target.proposalDigest,'a'.repeat(64),f.clock()),/commercial intent admission unavailable/);
  }
  assert.equal((await coordinator.reserve(f.auth,target)).status,'review_required');
  assert.equal((await one(commercial,'SELECT spent_units FROM dana_review_meter_balance')).spent_units,0);assert.equal(m.calls(),0);
 }
});

// End-to-end orchestrator against the real journal runner and canonical ledger.
// All external requests remain mocked; no remote bindings or payment activity.
test('native canonical commercial lifecycle: one approved command completes one metered step',async t=>{
 const {db,commercial}=await fresh(t,true,true,true);
 const f=await seed(db,{metered:true,split:true,fullCommercial:true}),p=f.start.proposal,action=p.action;
 const registry=createCoreRegistry([{key:action,effect:'write',dataClass:'public',permission:'fixture.write',inputSchemaId:'in',outputSchemaId:'out',maxCostMicroUsd:20}]);
 const budget=createD1AgentBudget(db,{registry,authorize:()=>true,quote:()=>({verified:true,standardTextOnly:true,provider:'openai',modelId:'fixture-luna',inputBound:6,outputBound:4}),clock:f.clock,budgetEnv,lunaModelId:'fixture-luna',...pricing});
 const tariff={model:'fixture-luna',version:'fixture-v1',inputRate:1000000,outputRate:1000000};
 const env={DB:db,DANA_COMMERCIAL_DB:commercial,DANA_COMMERCIAL_MODE:'production-authorized-v1',BOR_CORE_AGENT_COMMERCIAL_PILOT_ENABLED:'true',BOR_CORE_AGENT_COMMERCIAL_PILOT_OWNER_ID:f.scope.userId,DANA_PRODUCTION_MERCHANT_ID:'merchant',DANA_PRODUCTION_CLIENT_ID:'client',BOR_OPENAI_BOUNDED_RESPONSES_ENABLED:'true',BOR_OPENAI_AGENTS_API_KEY:'synthetic-only',BOR_OPENAI_BOUNDED_RESPONSES_PROJECT:'proj_fixture',BOR_OPENAI_BOUNDED_RESPONSES_MODEL:'fixture-luna'};
 const coordTarget={workspaceId:p.workspaceId,taskId:p.taskId,runId:p.runId,operationKey:p.admissionRef,proposalDigest:agentApprovalProposalDigest(p)};
 const authorize=async(auth,target)=>auth===f.auth&&Object.keys(coordTarget).every(k=>target[k]===coordTarget[k]);
 const ownerBound=b=>b.scope.userId===f.scope.userId&&b.scope.workspaceId===f.scope.workspaceId&&b.scope.taskId===f.scope.taskId&&b.runId===p.runId;
 let sends=0,counts=0,gets=0,correlation=null;
 const responseId='resp_native_lifecycle_fixture';
 const response=()=>Response.json({object:'response',id:responseId,model:'fixture-luna',status:'completed',service_tier:'default',metadata:{bor_dispatch_correlation:correlation},tools:[],output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Synthetic lifecycle answer'}]}],usage:{input_tokens:2,output_tokens:1,total_tokens:3}});
 const fetchImpl=async(url,init)=>{
  if(init.method==='GET'){gets++;assert.equal(url,'https://api.openai.com/v1/responses/'+responseId);return response();}
  if(url.endsWith('/input_tokens')){counts++;return Response.json({object:'response.input_tokens',input_tokens:6});}
  assert.equal(url,'https://api.openai.com/v1/responses');sends++;correlation=JSON.parse(init.body).metadata.bor_dispatch_correlation;return response();
 };
 const verifyHold=createCommercialAgentHoldVerifier(env,{clock:f.clock});
 const adapter=createCommercialOpenAIAgentAdapter(env,{auth:f.auth,action,adapterId:'fixture-adapter',clock:f.clock,tariff,authorize:async b=>ownerBound(b),verifyHold,fetchImpl});
 const verifyUsage=createCoreOpenAIUsageVerifier(env,{authorize:async b=>ownerBound(b),attestTariff:async(b,q)=>b.rateVersion==='fixture-v1'&&b.modelId==='fixture-luna'&&q.reservedMicroUsd===10,fetchImpl});
 const runtime=createD1AgentRun(db,{clock:f.clock,leaseMs:60000,registry,authorizeExternal:()=>true,meteredConfig:{rehearsal:true,usageSalt:budgetEnv.USAGE_SALT,modelId:'fixture-luna',...pricing,splitCommercial:true,verifyCommercialHold:verifyHold,verifyUsage},externalAdapters:[adapter]});
 const reservation=createCommercialAgentReservationCoordinator(env,{tariff,clock:f.clock,authorize});
 const settlement=createCommercialAgentSettlement(env,{tariff,clock:f.clock,authorize,fetchImpl});
 const lifecycle=createCommercialAgentLifecycle(env,{budget,reservation,runtime,settlement,adapterId:'fixture-adapter',action,authorize});
 await seedNativeSignedCommercialGrant(commercial,{owner:f.scope.userId,clock:f.clock});
 const target={workspaceId:p.workspaceId,taskId:p.taskId,approvalId:f.start.approvalId,proposal:p,startEventId:f.start.eventId,finishEventId:f.target.eventId,targetBytes:f.target.targetBytes,actionBytes:f.target.actionBytes};
 const completed=await lifecycle.runApproved(f.auth,target);
 assert.deepEqual(completed,{status:'completed',stage:'finish',retryAllowed:false,taskId:p.taskId,revision:4,actualMicroUsd:3});
 assert.equal(await f.revision(),4);assert.equal(sends,1);assert.equal(counts,1);assert.equal(gets,3);
 assert.equal((await one(commercial,'SELECT spent_units FROM dana_review_meter_balance')).spent_units,3);
 assert.equal((await one(commercial,'SELECT held_units FROM dana_review_meter_balance')).held_units,0);
 assert.equal((await one(commercial,'SELECT count(*) n FROM dana_review_meter_outcome')).n,1);
 assert.notEqual((await lifecycle.runApproved(f.auth,target)).status,'completed');
 assert.equal(sends,1);assert.equal((await one(commercial,'SELECT spent_units FROM dana_review_meter_balance')).spent_units,3);
});
