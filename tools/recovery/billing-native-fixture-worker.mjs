import {createLocalCoreGateway,recoverGatewayArtifact} from '../../src/billing-core-gateway-offline.js';
import {createSyntheticCoreRecoveryWorker} from '../../src/billing-core-recovery-worker-offline.js';
import {inspectUnifiedSyntheticBillingWindow} from '../../src/billing-unified-reconciliation-offline.js';
import {provisionMixedCoreTask,simulateMixedCoreStep,inspectMixedCoreTask,recoverMixedCoreStep} from '../../src/billing-core-mixed-offline.js';
import {simulateTypedSettlement,recoverTypedSettlement,inspectSharedSyntheticWallet} from '../../src/billing-typed-settlement-offline.js';
import {provisionSyntheticCoreBillingTask,simulateCoreMeteredStep,inspectSyntheticCoreBillingTask} from '../../src/billing-core-integration-offline.js';
// LOCAL TEST WORKER ONLY. Never import this module from a deployed entrypoint.
// No provider bindings or outbound fetches; only fixed synthetic fixtures.
import {simulateJournaledModelCall} from '../../src/billing-provider-journal-offline.js';
import {inspectJournaledSettlement,recoverJournaledSettlement} from '../../src/billing-provider-settlement-offline.js';
import {getBillingWalletAudit,createSyntheticBillingQuote,createSyntheticBillingOrder,
 bindSyntheticInvoiceReference,recordSyntheticBillingEvent} from '../../src/billing-ledger-foundation.js';
const NOW=1800000000000,OWNER='native-synthetic-owner',OTHER='native-synthetic-other';
const tariff=Object.freeze({modelId:'offline-model-001',rateVersion:'NATIVE-SYNTHETIC-001',
 maxInputTokens:1000,maxOutputTokens:500,maxToolCredits:0,inputRateMicroUsdPerMillion:750000n,
 outputRateMicroUsdPerMillion:4500000n,toolRateMicroUsdPerCredit:8000n,creditValueMicroUsd:100n});
const response={id:'chatcmpl-nativefixture',object:'chat.completion',model:tariff.modelId,
 usage:{prompt_tokens:600,completion_tokens:200,total_tokens:800}};
const check=(v,msg)=>{if(!v)throw Error(msg);};
const opts=(requestId,userId=OWNER)=>({requestId,userId,nowMs:NOW+6000});
const audit=(db,id)=>inspectJournaledSettlement(db,opts(id));
const call=(db,id,invoke,nowMs=NOW+5000,userId=OWNER)=>simulateJournaledModelCall({
 db,userId,requestId:id,nowMs,providerKind:'openai-chat-completions',tariff,invoke});
const count=async(db,table)=>Number((await db.prepare('SELECT COUNT(*) AS n FROM '+table).first()).n);
const exposure=async(db)=>Number((await db.prepare('SELECT COALESCE(SUM(encumbered_micro_usd),0) AS n FROM billing_provider_budget_exposure').first()).n);
async function grant(db,userId,suffix){
 const quoteId='BQSTAGE-NATIVE-'+suffix,orderId='BSTAGE-NATIVE-'+suffix,providerReference='STAGE-REF-NATIVE-'+suffix;
 await db.prepare('INSERT INTO users(id,email,name,picture,created_at,updated_at) VALUES(?,?,?,?,?,?)')
  .bind(userId,userId+'@example.invalid','Synthetic','',NOW,NOW).run();
 const quote=await createSyntheticBillingQuote(db,{quoteId,userId,sku:'basic',proposedCredits:3000,
  proposedTariffVersion:'UNAPPROVED-OFFLINE-001',fxIdrPerUsd:'18000.25',fxSource:'offline-fx',
  issuedAtMs:NOW,expiresAtMs:NOW+600000,gatewayMethod:'BT',gatewayFeeIdr:4000,
  gatewayFeeSource:'offline-fee',gatewayFeeTaxIdr:480,providerBudgetUsd:'0.30',fxReserveIdr:500,
  refundReserveIdr:700,otherVariableCostsIdr:1000,minimumContributionBps:2000});
 await createSyntheticBillingOrder(db,{orderId,quoteId,userId,nowMs:NOW});
 await bindSyntheticInvoiceReference(db,{orderId,userId,providerReference});
 await recordSyntheticBillingEvent(db,{eventKey:'BPE:paid:'+orderId,orderId,eventType:'payment_verified',
  providerReference,amountIdr:Number(quote.lockedIdr),checkedAtMs:NOW+1});
}
async function phaseOne(db){
 await grant(db,OWNER,'000001');await grant(db,OTHER,'000002');
 for(const day of [Math.floor(NOW/86400000),Math.floor(NOW/86400000)+1])
  for(const scope of ['global','openai-chat-completions'])
   await db.prepare('INSERT INTO billing_provider_daily_limits VALUES(?,?,?)').bind(day,scope,7350).run();
 const cases=[];let calls=0;
 const invoke=async()=>{calls++;return response};
 const first=await call(db,'NATIVE-BILLING-001',invoke);
 check(first.status==='settled'&&first.billedCredits===14,'initial settlement');
 check((await audit(db,'NATIVE-BILLING-001')).consistent,'cross ledger');
 cases.push('native atomic settlement');
 const replay=await call(db,'NATIVE-BILLING-001',invoke);
 check(!replay.providerInvoked&&calls===1,'duplicate invocation');
 cases.push('replay blocked');
 const competing=await Promise.all([call(db,'NATIVE-BILLING-002',invoke),call(db,'NATIVE-BILLING-002',invoke)]);
 check(competing.filter(x=>x.providerInvoked).length===1&&calls===2,'concurrent replay');
 cases.push('concurrent identical request');
 const foreign=await inspectJournaledSettlement(db,opts('NATIVE-BILLING-001',OTHER));
 check(foreign.state==='not_found','owner isolation');cases.push('owner isolation');
 await db.prepare("CREATE TRIGGER native_injected_failure BEFORE INSERT ON billing_credit_ledger WHEN NEW.event_type='usage' BEGIN SELECT RAISE(ABORT,'native injected'); END").run();
 const pending=await call(db,'NATIVE-BILLING-003',invoke);
 check(pending.reason==='settlement_unconfirmed'&&(await audit(db,'NATIVE-BILLING-003')).state==='measured_pending','failure rollback');
 check(await count(db,'billing_provider_finalizations')===2&&await exposure(db)===5700,'atomic rollback');
 check((await getBillingWalletAudit(db,OWNER)).availableCredits===2972,'wallet rollback');cases.push('native transaction rollback');
 await db.prepare('DROP TRIGGER native_injected_failure').run();
 const denied=await call(db,'NATIVE-BILLING-004',invoke);
 check(!denied.providerInvoked&&calls===3,'daily budget cap');cases.push('native budget cap');
 const cancelled=await recoverJournaledSettlement(db,{...opts('NATIVE-BILLING-004'),cancelUndispatched:true});
 check(cancelled.state==='cancelled','undispatched cancel');cases.push('undispatched recovery');
 return {cases,syntheticInvocations:calls,providerBindings:0,remoteDatabase:false};
}
async function phaseTwo(db){
 const cases=[];let calls=0;
 const pending=await audit(db,'NATIVE-BILLING-003');
 check(pending.state==='measured_pending','persisted measured pending');cases.push('restart persisted evidence');
 const recovered=await Promise.all([recoverJournaledSettlement(db,opts('NATIVE-BILLING-003')),recoverJournaledSettlement(db,opts('NATIVE-BILLING-003'))]);
 check(recovered.every(x=>x.state==='settled'&&x.consistent),'restart recovery');cases.push('restart concurrent settlement');
 check(await exposure(db)===4050&&(await getBillingWalletAudit(db,OWNER)).availableCredits===2958,'settled balances');cases.push('native reconciled balances');
 const unknown=await call(db,'NATIVE-BILLING-005',async()=>{calls++;throw Error('synthetic timeout');});
 check(unknown.reason==='provider_outcome_unknown','unknown hold');
 const held=await recoverJournaledSettlement(db,{...opts('NATIVE-BILLING-005'),cancelUndispatched:true});
 check(held.state==='unknown_pending'&&await exposure(db)===7050,'unknown remains held');cases.push('unknown outcome retained');
 const next=NOW+86400000+5000;
 // Prior unresolved 3000 plus two admitted 3000s; use a 7350 limit.
 const nextCall=await call(db,'NATIVE-BILLING-006',async()=>{calls++;return response;},next);
 check(nextCall.status==='settled','next day allowed within cap');
 const nextUnknown=await call(db,'NATIVE-BILLING-007',async()=>{calls++;throw Error('synthetic timeout');},next);
 check(nextUnknown.status==='reconciliation_required'&&nextUnknown.providerInvoked,'next day unknown');
 const blocked=await call(db,'NATIVE-BILLING-008',async()=>{calls++;return response;},next);
 check(!blocked.providerInvoked&&calls===3,'cross-day carry');cases.push('cross-day global/provider carry');
 const oldReplay=await call(db,'NATIVE-BILLING-003',async()=>{calls++;return response;});
 check(!oldReplay.providerInvoked&&calls===3,'recovered replay blocked');cases.push('recovered replay');
 check((await getBillingWalletAudit(db,OWNER)).reconciled&& (await getBillingWalletAudit(db,OTHER)).availableCredits===3000,'final wallets');
 cases.push('final wallet reconciliation');
 return {cases,syntheticInvocations:calls,providerBindings:0,remoteDatabase:false};
}
async function phaseCore(db){
 const cases=[],now=NOW+2*86400000+5000;
 for(const kind of ['global','openai-chat-completions'])
  await db.prepare('INSERT INTO billing_provider_daily_limits VALUES(?,?,?)').bind(Math.floor(now/86400000),kind,50000).run();
 const caps=['chat','research','memory','automations','agent','forge','studio'];
 const scope={userId:OWNER,workspaceId:'native-workspace',taskId:'native-core-task'};
 const ctx={principal:{kind:'user',subjectId:OWNER},channel:'chat',requestId:'native-core-root',
  workspaceId:scope.workspaceId,taskId:scope.taskId,deadlineAt:now+60000,maxCostMicroUsd:21000,maxSteps:7};
 const plan=caps.map((capability,i)=>({id:'s'+i,capability,action:capability+'.text',dependsOn:i?['s'+(i-1)]:[]}));
 await provisionSyntheticCoreBillingTask(db,{context:ctx,steps:plan,nowMs:now});
 let calls=0;const invoke=async()=>{calls++;return response};
 const step=(stepId,extra={})=>simulateCoreMeteredStep(db,{...scope,stepId,nowMs:now,providerKind:'openai-chat-completions',tariff,invoke,...extra});
 const before=(await getBillingWalletAudit(db,OWNER)).availableCredits;
 check(!(await step('s1')).providerInvoked,'Core dependency must settle');
 cases.push('native Core dependency fence');
 for(let i=0;i<7;i++){
  const r=await step('s'+i);check(r.status==='settled'&&r.capability===caps[i],'Core metering '+caps[i]);
 }
 const totals=await inspectSyntheticCoreBillingTask(db,scope);
 check(calls===7&&totals.billedCredits==='98'&&totals.settledCostMicroUsd==='9450'&&totals.remainingTaskBudgetMicroUsd==='0','Core shared totals');
 check((await getBillingWalletAudit(db,OWNER)).availableCredits===before-98,'Core shared wallet');
 cases.push('native seven capability shared ledger');
 check(!(await step('s0')).providerInvoked&&!(await step('s0',{userId:OTHER})).providerInvoked&&calls===7,'Core replay or foreign scope');
 cases.push('native Core replay and owner fence');
 const second={taskId:'native-cap-task',requestId:'native-cap-root'};
 await provisionSyntheticCoreBillingTask(db,{context:{...ctx,...second,maxCostMicroUsd:3000},
  steps:plan.slice(0,2).map(s=>({...s,dependsOn:[]})),nowMs:now});
 const competing=await Promise.all([step('s0',{taskId:second.taskId}),step('s1',{taskId:second.taskId})]);
 const capped=await inspectSyntheticCoreBillingTask(db,{...scope,taskId:second.taskId});
 check(calls===8&&competing.filter(r=>r.status==='settled').length===1&&capped.reservedSteps===1&&capped.remainingTaskBudgetMicroUsd==='0','Core native atomic shared task cap');
 cases.push('native Core concurrent task cap');
 return {cases,syntheticInvocations:calls,providerBindings:0,remoteDatabase:false};
}
async function phaseTyped(db){
 const cases=[],now=NOW+3*86400000+5000,day=Math.floor(now/86400000);
 for(const k of ['global','openai-chat-completions'])
  await db.prepare('INSERT INTO billing_provider_daily_limits VALUES(?,?,?)').bind(day,k,50000).run();
 await db.prepare('INSERT INTO billing_typed_external_limits VALUES(?,?)').bind(day,50000).run();
 const specs=[['image','images',1000n,1],['voice','audio_milliseconds',1000n,60000],
 ['embedding','input_tokens',1000000n,100],['tool','tool_calls',200n,1],['external','requests',100n,1]];
 const card=(m,u,rate)=>({key:m,provider:['tool','external'].includes(m)?'external-fixture':'openai-chat-completions',
  model:'fixture-'+m,version:'NATIVE-TYPED-001',modality:m,rates:{[u]:rate},creditValueMicroUsd:100n});
 const receipt=(q,units)=>({provider:q.provider,model:q.model,version:q.version,modality:q.modality,measured:true,units});
 let calls=0;
 const invoke=q=>{calls++;return receipt(q,q.maxUnits)};
 const run=(requestId,m,u,rate,n,extra={})=>simulateTypedSettlement(db,{userId:OTHER,requestId,nowMs:now,
 card:card(m,u,rate),maxUnits:{[u]:n},invoke,...extra});
 const before=(await inspectSharedSyntheticWallet(db,{userId:OTHER})).availableCredits;
 for(const [m,u,rate,n] of specs)check((await run('NATIVE-TYPED-'+m,m,u,rate,n)).status==='settled','native typed '+m);
 check(calls===5&&(await inspectSharedSyntheticWallet(db,{userId:OTHER})).availableCredits===before-24,'typed wallet totals');
 cases.push('native five typed modalities share credit ledger');
 const id='NATIVE-TYPED-RECOVERY';
 await db.prepare("CREATE TRIGGER native_typed_fail BEFORE INSERT ON billing_credit_ledger WHEN NEW.event_type='usage' BEGIN SELECT RAISE(ABORT,'native typed injection'); END").run();
 const pending=await run(id,'image','images',1000n,2);
 check(pending.reason==='settlement_unconfirmed'&&(await inspectSharedSyntheticWallet(db,{userId:OTHER})).heldCredits===20,'typed rollback');
 await db.prepare('DROP TRIGGER native_typed_fail').run();
 const opts={userId:OTHER,requestId:id,nowMs:now+6000};
 const pair=await Promise.all([recoverTypedSettlement(db,opts),recoverTypedSettlement(db,opts)]);
 check(pair.every(r=>r.status==='settled'&&r.consistent)&&calls===6,'typed recovery');
 check(!(await run(id,'image','images',1000n,2)).providerInvoked&&calls===6,'typed replay');
 cases.push('native typed rollback concurrent recovery and replay');
 const unknown=await run('NATIVE-TYPED-UNKNOWN','image','images',1000n,2,{invoke:async()=>{calls++;throw Error('unknown')}});
 check(unknown.reason==='unknown'&&(await inspectSharedSyntheticWallet(db,{userId:OTHER})).heldCredits===20,'typed unknown hold');
 const next=now+86400000;
 for(const k of ['global','openai-chat-completions'])
  await db.prepare('INSERT INTO billing_provider_daily_limits VALUES(?,?,?)').bind(day+1,k,7000).run();
 const denied=await call(db,'NATIVE-TYPED-CROSSDAY',async()=>{calls++;return response},next,OTHER);
 check(!denied.providerInvoked&&calls===7,'typed cross-day global exposure blocks text');
 cases.push('native typed unknown carry blocks next-day text');
 return {cases,syntheticInvocations:calls,providerBindings:0,remoteDatabase:false};
}
async function phaseMixed(db){
 const now=NOW+5*86400000+5000,day=Math.floor(now/86400000),cases=[];
 for(const k of ['global','openai-chat-completions'])
  await db.prepare('INSERT INTO billing_provider_daily_limits VALUES(?,?,?)').bind(day,k,50000).run();
 await db.prepare('INSERT INTO billing_typed_external_limits VALUES(?,?)').bind(day,50000).run();
 const actions=['chat.text','research.external','memory.embedding','automations.tool','agent.text','forge.text','studio.image','studio.voice'];
 const specs={image:['images',1000n,1],voice:['audio_milliseconds',1000n,60000],
 embedding:['input_tokens',1000000n,100],tool:['tool_calls',200n,1],external:['requests',100n,1]};
 const scope={userId:OWNER,workspaceId:'native-mixed-workspace',taskId:'native-mixed-task'};
 const ctx={principal:{kind:'user',subjectId:OWNER},channel:'chat',requestId:'native-mixed-root',
 workspaceId:scope.workspaceId,taskId:scope.taskId,deadlineAt:now+60000,maxCostMicroUsd:11400,maxSteps:8};
 const plan=actions.map((action,i)=>({id:'m'+i,capability:action.split('.')[0],action,dependsOn:i?['m'+(i-1)]:[]}));
 let calls=0;
 function step(i,extra={}){
  const m=actions[i].split('.')[1];
  const params=m==='text'?{providerKind:'openai-chat-completions',tariff,invoke:async()=>{calls++;return response}}:
   (()=>{const [u,rate,n]=specs[m];return {card:{key:m,provider:['tool','external'].includes(m)?'external-fixture':'openai-chat-completions',
   model:'fixture-'+m,version:'NATIVE-MIXED-001',modality:m,rates:{[u]:rate},creditValueMicroUsd:100n},
   maxUnits:{[u]:n},invoke:async q=>{calls++;return {provider:q.provider,model:q.model,version:q.version,modality:q.modality,measured:true,units:q.maxUnits}}}})();
  return simulateMixedCoreStep(db,{...scope,stepId:'m'+i,nowMs:now+10+i*10,...params,...extra});
 }
 await provisionMixedCoreTask(db,{context:ctx,steps:plan,nowMs:now});
 check(!(await step(1)).providerInvoked,'mixed dependency before predecessor');
 const before=(await inspectSharedSyntheticWallet(db,{userId:OWNER})).availableCredits;
 for(let i=0;i<actions.length;i++)check((await step(i)).status==='settled','native mixed '+actions[i]);
 const total=await inspectMixedCoreTask(db,scope);
 check(total.settledSteps===8&&total.billedCredits==='66'&&total.settledCostMicroUsd==='6450'&&total.remainingTaskBudgetMicroUsd==='0','native mixed totals');
 check((await inspectSharedSyntheticWallet(db,{userId:OWNER})).availableCredits===before-66&&calls===8,'mixed shared wallet');
 cases.push('native mixed six modalities seven capability labels');
 check(!(await step(6)).providerInvoked&&!(await step(0,{userId:OTHER})).providerInvoked&&calls===8,'mixed replay or foreign scope');
 cases.push('native mixed dependency replay and owner fence');
 const next={taskId:'native-mixed-recovery',requestId:'native-mixed-recovery-root'};
 await provisionMixedCoreTask(db,{context:{...ctx,...next,maxCostMicroUsd:4000},
 steps:[{...plan[6],dependsOn:[]},{...plan[0],dependsOn:['m6']}],nowMs:now});
 await db.prepare("CREATE TRIGGER native_mixed_fail BEFORE INSERT ON billing_credit_ledger WHEN NEW.event_type='usage' BEGIN SELECT RAISE(ABORT,'native mixed injection'); END").run();
 const pending=await step(6,{taskId:next.taskId});
 check(pending.reason==='settlement_unconfirmed'&&!(await step(0,{taskId:next.taskId})).providerInvoked,'mixed pending fence');
 await db.prepare('DROP TRIGGER native_mixed_fail').run();
 const opts={...scope,taskId:next.taskId,stepId:'m6',nowMs:now+6000};
 const pair=await Promise.all([recoverMixedCoreStep(db,opts),recoverMixedCoreStep(db,opts)]);
 check(pair.every(r=>r.status==='settled'&&r.consistent)&&calls===9,'mixed recovery');
 check((await step(0,{taskId:next.taskId,nowMs:now+6010})).status==='settled'&&calls===10,'mixed recovery unlocks dependency');
 cases.push('native mixed recovery unlocks text without redispatch');
 return {cases,syntheticInvocations:calls,providerBindings:0,remoteDatabase:false};
}
async function phaseGateway(db){
 const now=NOW+6*86400000+5000,day=Math.floor(now/86400000),cases=[];
 for(const k of ['global','openai-chat-completions'])await db.prepare('INSERT INTO billing_provider_daily_limits VALUES(?,?,?)').bind(day,k,50000).run();
 await db.prepare('INSERT INTO billing_typed_external_limits VALUES(?,?)').bind(day,50000).run();
 const scope={userId:OWNER,workspaceId:'native-gateway',taskId:'gateway-task'};
 const ctx={principal:{kind:'user',subjectId:OWNER},channel:'chat',requestId:'native-gateway-root',
 workspaceId:scope.workspaceId,taskId:scope.taskId,deadlineAt:now+60000,maxCostMicroUsd:4100,maxSteps:3};
 const plan=[{id:'r',capability:'research',action:'research.external',dependsOn:[]},
 {id:'s',capability:'studio',action:'studio.image',dependsOn:['r']},
 {id:'c',capability:'chat',action:'chat.text',dependsOn:['s']}];
 let calls=0;
 const typed=(key,action,modality,provider,unit,rate)=>({key,action,modality,provider,
 card:{key,provider,model:'fixture-'+key,version:'NATIVE-GATEWAY-001',modality,rates:{[unit]:rate},creditValueMicroUsd:100n},maxUnits:{[unit]:1},
 invoke:async({bounds,inputs})=>{calls++;return {receipt:{provider:bounds.provider,model:bounds.model,version:bounds.version,modality:bounds.modality,measured:true,units:bounds.maxUnits},
 artifact:{kind:'fixture',content:(inputs[0]?.payload.content??'start')+'|'+key}};}});
 const adapters=[typed('research','research.external','external','external-fixture','requests',100n),
 typed('studio','studio.image','image','openai-chat-completions','images',1000n),
 {key:'chat',action:'chat.text',modality:'text',provider:'openai-chat-completions',tariff,invoke:async({inputs})=>{
 calls++;check(inputs[0]?.payload.content==='start|research|studio','gateway artifact content handoff');return {receipt:response,artifact:{kind:'fixture',content:'complete'}};}}];
 const g=createLocalCoreGateway(adapters);
 await g.provision(db,{context:ctx,steps:plan,nowMs:now});
 const run=(stepId,extra={})=>g.execute(db,{...scope,stepId,nowMs:now+10,...extra});
 check(!(await run('s')).providerInvoked,'gateway dependency before publish');
 for(const s of plan)check((await run(s.id)).status==='published','gateway publish '+s.id);
 check((await inspectMixedCoreTask(db,scope)).billedCredits==='25'&&calls===3,'gateway shared ledger');
 cases.push('native gateway content handoff across three modalities');
 check((await run('c')).status==='already_published'&&!(await run('r',{userId:OTHER})).providerInvoked&&calls===3,'gateway replay owner fence');
 cases.push('native gateway replay and owner isolation');
 return {cases,syntheticInvocations:calls,providerBindings:0,remoteDatabase:false};
}
async function phaseOutbox(db){
 const now=NOW+7*86400000+5000,day=Math.floor(now/86400000);
 for(const k of ['global','openai-chat-completions'])await db.prepare('INSERT INTO billing_provider_daily_limits VALUES(?,?,?)').bind(day,k,50000).run();
 const scope={userId:OWNER,workspaceId:'native-outbox',taskId:'outbox-task'};
 const ctx={principal:{kind:'user',subjectId:OWNER},channel:'chat',requestId:'native-outbox-root',
 workspaceId:scope.workspaceId,taskId:scope.taskId,deadlineAt:now+60000,maxCostMicroUsd:3000,maxSteps:1};
 let calls=0;
 const g=createLocalCoreGateway([{key:'chat',action:'chat.text',modality:'text',provider:'openai-chat-completions',tariff,
 invoke:async()=>{calls++;return {receipt:response,artifact:{kind:'fixture',content:'persisted output'}};}}]);
 await g.provision(db,{context:ctx,steps:[{id:'c',capability:'chat',action:'chat.text',dependsOn:[]}],nowMs:now});
 await db.prepare("CREATE TRIGGER native_outbox_fail BEFORE INSERT ON billing_core_gateway_artifacts BEGIN SELECT RAISE(ABORT,'native outbox injection'); END").run();
 const r=await g.execute(db,{...scope,stepId:'c',nowMs:now+10});
 check(r.status==='artifact_publication_required'&&calls===1,'native staged publication failure');
 await db.prepare('DROP TRIGGER native_outbox_fail').run();
 return {cases:['native artifact staged despite publication failure'],syntheticInvocations:calls,providerBindings:0,remoteDatabase:false};
}
async function phaseOutboxRecovery(db){
 const scope={userId:OWNER,workspaceId:'native-outbox',taskId:'outbox-task',stepId:'c',nowMs:NOW+7*86400000+7000};
 const pair=await Promise.all([recoverGatewayArtifact(db,scope),recoverGatewayArtifact(db,scope)]);
 check(pair.every(r=>['published','already_published'].includes(r.status)&&!r.providerInvoked),'native restart outbox recovery');
 const audit=await inspectMixedCoreTask(db,scope);
 check(audit.billedCredits==='14'&&audit.settledSteps===1,'native restart outbox single debit');
 check((await recoverGatewayArtifact(db,{...scope,userId:OTHER})).status==='not_found','native outbox owner fence');
 return {cases:['native outbox recovery after Worker restart','native artifact recovery single debit and owner fence'],syntheticInvocations:0,providerBindings:0,remoteDatabase:false};
}

async function phaseRecoveryWorker(db){
 const now=NOW+8*86400000+5000,day=Math.floor(now/86400000),cases=[];
 for(const k of ['global','openai-chat-completions'])
  await db.prepare('INSERT INTO billing_provider_daily_limits VALUES(?,?,?)').bind(day,k,250000).run();
 const workspaceId='native-recovery-workspace';
 const context=(taskId,requestId,maxCostMicroUsd)=>({
  principal:{kind:'user',subjectId:OWNER},channel:'chat',requestId,workspaceId,taskId,
  deadlineAt:now+60000,maxCostMicroUsd,maxSteps:1
 });
 const provision=async(taskId,requestId,step,maxCostMicroUsd)=>provisionMixedCoreTask(db,{
  context:context(taskId,requestId,maxCostMicroUsd),steps:[step],nowMs:now
 });
 const textStep=(taskId,stepId,invoke=async()=>{calls++;return response;})=>simulateMixedCoreStep(db,{
  userId:OWNER,workspaceId,taskId,stepId,nowMs:now+10,providerKind:'openai-chat-completions',tariff,invoke
 });
 const imageCard={key:'native-recovery-image',provider:'openai-chat-completions',model:'fixture-image',
  version:'NATIVE-RECOVERY-001',modality:'image',rates:{images:1000n},creditValueMicroUsd:100n};
 const imageStep=(taskId,stepId,invoke)=>simulateMixedCoreStep(db,{
  userId:OWNER,workspaceId,taskId,stepId,nowMs:now+10,card:imageCard,maxUnits:{images:1},invoke
 });
 let calls=0;
 await provision('native-recovery-text','native-recovery-text-root',
  {id:'t0',capability:'chat',action:'chat.text',dependsOn:[]},3000);
 await db.prepare("CREATE TRIGGER native_recovery_text_fail BEFORE INSERT ON billing_credit_ledger WHEN NEW.event_type='usage' BEGIN SELECT RAISE(ABORT,'native recovery text injection'); END").run();
 const textPending=await textStep('native-recovery-text','t0');
 await db.prepare('DROP TRIGGER native_recovery_text_fail').run();
 check(textPending.reason==='settlement_unconfirmed','recovery worker measured text fixture');
 const textScope={operatorId:'native-recovery-operator',userId:OWNER,workspaceId,taskId:'native-recovery-text',stepId:'t0'};
 const denied=createSyntheticCoreRecoveryWorker({db,authorizeOperator:async()=>false,clock:()=>now+6000});
 check((await denied.recover({...textScope,action:'settle_measured'})).status==='denied','recovery worker operator denial');
 const textMapping=await db.prepare('SELECT request_id FROM billing_core_step_scopes WHERE user_id=? AND workspace_id=? AND task_id=? AND step_id=?').bind(OWNER,workspaceId,'native-recovery-text','t0').first();
 check(typeof textMapping?.request_id==='string'&&(await inspectJournaledSettlement(db,{userId:OWNER,requestId:textMapping.request_id})).state==='measured_pending','denied recovery retains hold');
 let approvals=0;
 const revoked=createSyntheticCoreRecoveryWorker({db,clock:()=>now+6000,
  authorizeOperator:async x=>x.action==='settle_measured'?++approvals===1:true});
 check((await revoked.recover({...textScope,action:'settle_measured'})).status==='authorization_revoked','recovery worker reauthorization');
 const authorize=async x=>x.operatorId==='native-recovery-operator'&&x.scope.userId===OWNER&&
  ['inspect','settle_measured','cancel_undispatched'].includes(x.action);
 const worker=createSyntheticCoreRecoveryWorker({db,authorizeOperator:authorize,clock:()=>now+6000});
 const snapshot=await worker.inspect(textScope);
 check(snapshot.status==='snapshot'&&snapshot.attempt.state==='measured_pending','recovery worker scoped text snapshot');
 const recovered=await worker.recover({...textScope,action:'settle_measured'});
 check(recovered.status==='recovered'&&recovered.after.state==='settled'&&recovered.after.consistent,'recovery worker measured text recovery');
 check((await worker.recover({...textScope,action:'settle_measured'})).status==='already_terminal','recovery worker text replay');
 check(!(await textStep('native-recovery-text','t0')).providerInvoked&&calls===1,'recovery worker does not redispatch text');
 cases.push('operator-gated measured text recovery and replay fence');

 await provision('native-recovery-unknown','native-recovery-unknown-root',
  {id:'u0',capability:'studio',action:'studio.image',dependsOn:[]},1000);
 const unknown=await imageStep('native-recovery-unknown','u0',async()=>{calls++;throw Error('native provider timeout');});
 check(unknown.status==='reconciliation_required'&&unknown.providerInvoked,'native unknown typed fixture');
 const unknownScope={operatorId:'native-recovery-operator',userId:OWNER,workspaceId,taskId:'native-recovery-unknown',stepId:'u0'};
 const held=await worker.recover({...unknownScope,action:'settle_measured'});
 const cancelUnknown=await worker.recover({...unknownScope,action:'cancel_undispatched'});
 check(held.status==='held_unknown_outcome'&&cancelUnknown.status==='held_unknown_outcome','unknown outcome remains held');
 const unknownSnapshot=await worker.inspect(unknownScope);
 check(unknownSnapshot.attempt.status==='unknown_pending'&&unknownSnapshot.attempt.heldCredits===10,'unknown typed hold retained');
 cases.push('unknown typed outcome remains held despite cancellation request');

 await provision('native-recovery-undispatched','native-recovery-undispatched-root',
  {id:'d0',capability:'studio',action:'studio.image',dependsOn:[]},1000);
 await db.prepare("CREATE TRIGGER native_recovery_dispatch_fail BEFORE INSERT ON billing_typed_dispatches BEGIN SELECT RAISE(ABORT,'native recovery dispatch injection'); END").run();
 const undispatched=await imageStep('native-recovery-undispatched','d0',async q=>{calls++;return {provider:q.provider,model:q.model,version:q.version,modality:q.modality,measured:true,units:q.maxUnits};});
 await db.prepare('DROP TRIGGER native_recovery_dispatch_fail').run();
 check(undispatched.reason==='dispatch_unconfirmed'&&!undispatched.providerInvoked&&calls===2,'native undispatched typed fixture');
 const undispatchedScope={operatorId:'native-recovery-operator',userId:OWNER,workspaceId,taskId:'native-recovery-undispatched',stepId:'d0'};
 check((await worker.recover({...undispatchedScope,action:'settle_measured'})).status==='action_state_mismatch','undispatched cannot settle as measured');
 const cancelled=await worker.recover({...undispatchedScope,action:'cancel_undispatched'});
 check(cancelled.status==='recovered'&&cancelled.after.status==='cancelled'&&cancelled.after.consistent,'explicit undispatched cancellation');
 check(!(await imageStep('native-recovery-undispatched','d0')).providerInvoked&&calls===2,'cancelled typed attempt cannot redispatch');
 cases.push('proven undispatched typed attempt cancelled with explicit action');

 const report=await inspectUnifiedSyntheticBillingWindow(db,{userId:OWNER,startMs:now,endMs:now+86400000});
 check(report.complete&&report.reviewRequired&&report.textReservations.settled===1&&report.managedTextRecovery.settled===1,'unified text ledger snapshot');
 check(report.typed.unknown_pending===1&&report.typed.cancelled===1&&report.unreservedDebits.unreservedDebits===0,'unified typed and debit-source snapshot');
 check(report.sharedWallet.reconciled&&report.providerInvoiceVerified===false&&report.financialActionAuthorized===false,'unified shared wallet safety');
 cases.push('unified text and typed ledger audit with no false unreserved debit');
 return {cases,syntheticInvocations:calls,providerBindings:0,remoteDatabase:false};
}
async function phaseRecoveryWorkerRestart(db){
 const now=NOW+8*86400000+5000,workspaceId='native-recovery-workspace',cases=[];
 const authorize=async x=>x.operatorId==='native-recovery-operator'&&x.scope.userId===OWNER&&
  ['inspect','settle_measured','cancel_undispatched'].includes(x.action);
 const worker=createSyntheticCoreRecoveryWorker({db,authorizeOperator:authorize,clock:()=>now+7000});
 const textScope={operatorId:'native-recovery-operator',userId:OWNER,workspaceId,taskId:'native-recovery-text',stepId:'t0'};
 const unknownScope={operatorId:'native-recovery-operator',userId:OWNER,workspaceId,taskId:'native-recovery-unknown',stepId:'u0'};
 const undispatchedScope={operatorId:'native-recovery-operator',userId:OWNER,workspaceId,taskId:'native-recovery-undispatched',stepId:'d0'};
 const [text,unknown,undispatched]=await Promise.all([
  worker.inspect(textScope),worker.inspect(unknownScope),worker.inspect(undispatchedScope)
 ]);
 check(text.attempt.state==='settled'&&text.attempt.consistent===true,'restart persisted text recovery');
 check(unknown.attempt.status==='unknown_pending'&&undispatched.attempt.status==='cancelled','restart persisted typed recovery states');
 check((await worker.recover({...textScope,action:'settle_measured'})).status==='already_terminal'&&
  (await worker.recover({...unknownScope,action:'cancel_undispatched'})).status==='held_unknown_outcome'&&
  (await worker.recover({...undispatchedScope,action:'cancel_undispatched'})).status==='already_terminal','restart recovery is idempotent');
 cases.push('operator recovery state survives native Worker restart');
 const report=await inspectUnifiedSyntheticBillingWindow(db,{userId:OWNER,startMs:now,endMs:now+86400000});
 check(report.sharedWallet.reconciled&&report.typed.unknown_pending===1&&report.typed.cancelled===1&&
  report.unreservedDebits.unreservedDebits===0,'restart unified ledger reconciliation');
 cases.push('restart unified ledger and shared wallet remain reconciled');
 return {cases,syntheticInvocations:0,providerBindings:0,remoteDatabase:false};
}

export default {async fetch(request,env){
 const path=new URL(request.url).pathname;
 if(request.method==='GET'&&path==='/health')return Response.json({localFixture:true});
 if(request.method!=='POST'||!['/phase-one','/phase-two','/phase-core','/phase-typed','/phase-mixed','/phase-gateway','/phase-outbox','/phase-outbox-recovery','/phase-recovery-worker','/phase-recovery-worker-restart'].includes(path))return new Response(null,{status:404});
 try{return Response.json(await (path==='/phase-one'?phaseOne:path==='/phase-two'?phaseTwo:path==='/phase-core'?phaseCore:path==='/phase-typed'?phaseTyped:path==='/phase-mixed'?phaseMixed:path==='/phase-gateway'?phaseGateway:path==='/phase-outbox'?phaseOutbox:path==='/phase-recovery-worker'?phaseRecoveryWorker:path==='/phase-recovery-worker-restart'?phaseRecoveryWorkerRestart:phaseOutboxRecovery)(env.DB));}
 catch(e){return Response.json({error:String(e?.message??e).slice(0,500)},{status:500});}
}};
