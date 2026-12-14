// Offline approved-Agent reservation rehearsal. Uses the existing provider
// pool counters, receipt marker and task reservation table. No paid dispatch,
// second money ledger, payment gateway, production migration or post-dispatch refund.
import {createHash} from 'node:crypto';
import {createTaskState,applyTaskEvent} from '../src/core/task-state.js';
import {assertGenericJournalTask,assertSerialTaskStart} from '../src/core/task-admission.js';
import {prepareChatSessionWriteFence} from '../src/core/chat-session-write.js';
import {agentApprovalProposalDigest,agentApprovalSnapshotDigest} from './core-approval.js';
import {createTaskBudgetPricing} from './core-task-budget-pricing.js';
import {parseUsdMicro,calculateProviderCostMicroUsd} from '../src/credit-metering.js';
import {reserveProviderBudget} from '../src/provider-budget-pools.js';
import {createAgentCompanyFinance} from './core-agent-company-finance.js';
import {releaseCancelledD1Reservation} from './core-d1-cancelled-budget-recovery.js';

const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const units=x=>Number.isSafeInteger(x)&&x>=0;
const model=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(x);
const where='user_id=? AND workspace_id=? AND task_id=?';
const global='provider:openai:backup:text:global:micro-usd',pool=global+':pool:user';
export function agentBudgetOperationKey(p){
 return 'task-budget:'+hash(['core-budget-operation-v1',p.userId,p.workspaceId,p.taskId,p.stepId,p.expectedRevision]);
}
export function createD1AgentBudget(db,{registry,authorize,quote,clock=Date.now,budgetEnv,lunaModelId,rateVersion,rates,companyFinance=null}={}){
 if(typeof registry?.get!=='function'||typeof authorize!=='function'||typeof quote!=='function'||typeof clock!=='function'||
    !model(lunaModelId)||budgetEnv?.BOR_TEXT_PROVIDER_POOLS_ENABLED!=='true'||budgetEnv?.BOR_TEXT_PROVIDER_ACCOUNT_POOLS_ENABLED!=='true'||
    typeof budgetEnv.USAGE_SALT!=='string'||!budgetEnv.USAGE_SALT)throw Error('agent_budget_config_required');
 const company=createAgentCompanyFinance(db,companyFinance);
 const env=Object.freeze({...budgetEnv,DB:undefined}),pricing=createTaskBudgetPricing({rateVersion,rates});
 const capBig=parseUsdMicro(env.BOR_TEXT_BACKUP_DAILY_USD_LIMIT);
 if(capBig<1n||capBig>BigInt(Number.MAX_SAFE_INTEGER))throw Error('agent_budget_invalid_cap');
 const cap=Number(capBig);
 const fence=(sql,...args)=>db.prepare("SELECT json(CASE WHEN EXISTS ("+sql+") THEN 'null' ELSE 'agent budget changed' END)").bind(...args);
 const dayOf=at=>{
  if(!units(at)||at>8640000000000000)throw Error('agent_budget_clock');
  const day=new Date(at).toISOString().slice(0,10);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day))throw Error('agent_budget_clock');
  return day;
 };
 return Object.freeze({async reserve(auth,target){
  const user=auth?.session?.id,sessionHash=auth?.sessionHash,p=Object.freeze({...target?.proposal}),approvalId=target?.approvalId;
  const keys=[user,target?.workspaceId,target?.taskId];
  if(![...keys,approvalId].every(id)||p.userId!==keys[0]||p.workspaceId!==keys[1]||p.taskId!==keys[2]||
     !p.action?.startsWith('agent.external.')||p.expectedRevision>510||p.admissionRef!==agentBudgetOperationKey(p))
   throw Error('invalid_agent_budget_target');
  const proposalDigest=agentApprovalProposalDigest(p),op=p.admissionRef;
  const sessionFence=()=>prepareChatSessionWriteFence(db,user,sessionHash);
  const [journal,history,approvals,policies]=await db.batch([
   db.prepare('SELECT revision,plan_json FROM core_task_journals WHERE '+where).bind(...keys),
   db.prepare('SELECT revision,event_id,event_json FROM core_task_events WHERE '+where+' ORDER BY revision').bind(...keys),
   db.prepare('SELECT proposal_digest,issued_at,expires_at,consumed_at FROM core_action_approvals WHERE '+where+' AND approval_id=?').bind(...keys,approvalId),
   db.prepare('SELECT plan_digest,costs_json,policy_digest FROM core_task_budget_policies WHERE '+where).bind(...keys),
   sessionFence()
  ]);
  const head=journal.results[0],rows=history.results,a=approvals.results[0],policy=policies.results[0];
  if(!head||head.revision!==p.expectedRevision||rows.length!==head.revision)throw Error('agent_budget_stale_revision');
  let state=createTaskState(keys[2],{steps:JSON.parse(head.plan_json)});
  for(const row of rows){
   if(row.revision!==state.revision+1||!id(row.event_id))throw Error('agent_budget_history');
   state=applyTaskEvent(state,JSON.parse(row.event_json));
  }
  assertGenericJournalTask(state);
  const step=state.steps.find(s=>s.id===p.stepId);
  if(step?.capability!=='agent'||step.action!==p.action||step.approvalRef!==approvalId||state.stopping||
     agentApprovalSnapshotDigest(state)!==p.snapshotDigest)throw Error('agent_budget_approval_binding');
  const event={taskId:keys[2],expectedRevision:state.revision,type:'start',stepId:p.stepId,runId:p.runId,admissionRef:op};
  assertSerialTaskStart(state,event);applyTaskEvent(state,event);
  const plan=state.steps.map(({id,capability,action,dependsOn})=>({id,capability,action,dependsOn}));
  const planDigest=hash(['core-journal-budget-plan-v1',plan]);
  if(!policy||policy.plan_digest!==planDigest||policy.policy_digest!==hash(['core-journal-budget-policy-v1',...keys,planDigest,policy.costs_json]))
   throw Error('agent_budget_policy_required');
  const costs=JSON.parse(policy.costs_json);
  if(!Array.isArray(costs)||costs.length!==state.steps.length||costs.some((x,i)=>!Array.isArray(x)||x.length!==2||x[0]!==state.steps[i].id||!units(x[1])))
   throw Error('agent_budget_policy_required');
  const max=costs.find(x=>x[0]===p.stepId)?.[1];
  const binding=Object.freeze({scope:Object.freeze({userId:user,workspaceId:keys[1],taskId:keys[2]}),proposal:p,proposalDigest,approvalId,operationKey:op});
  const readQuote=()=>{
   const descriptor=registry.get(p.action);
   if(descriptor?.key!==p.action||descriptor.effect!=='write'||descriptor.requiresApproval!==true||descriptor.dataClass!=='public'||
      !id(descriptor.permission)||!units(max)||max<1||descriptor.maxCostMicroUsd!==max||
      authorize(Object.freeze({...binding,permission:descriptor.permission}))!==true)throw Error('agent_budget_permission_denied');
   const q=quote(binding);
   if(q?.verified!==true||q.standardTextOnly!==true||q.provider!=='openai'||q.modelId!==lunaModelId||
      !units(q.inputBound)||q.inputBound<1||!units(q.outputBound))throw Error('agent_budget_quote_required');
   const upper=calculateProviderCostMicroUsd({inputTokens:q.inputBound,outputTokens:q.outputBound,
    inputRateMicroUsdPerMillion:pricing.input,outputRateMicroUsdPerMillion:pricing.output});
   if(upper<1n||upper>BigInt(max)||upper>BigInt(cap))throw Error('agent_budget_quote_outside_policy');
   return {inputBound:q.inputBound,outputBound:q.outputBound,amount:Number(upper)};
  };
  const now=clock(),day=dayOf(now);
  const usable=at=>a&&a.proposal_digest===proposalDigest&&a.consumed_at===null&&units(a.issued_at)&&units(a.expires_at)&&a.issued_at<=at&&at<a.expires_at;
  if(!usable(now))throw Error('agent_budget_approval_unavailable');
  const q=readQuote(),amount=q.amount;
  const budgetBinding=hash(['core-budget-intent-v1',op,p.action,day,'openai',lunaModelId,amount]);
  const pricingDigest=pricing.digest(budgetBinding);
  const account=pool+':account:'+hash([day,'user:'+user,env.USAGE_SALT]);
  const historyJson=JSON.stringify(rows.map(r=>[r.revision,r.event_id,r.event_json]));
  const exactHistory=()=>fence('SELECT 1 WHERE (SELECT count(*) FROM core_task_events WHERE '+where+')=? AND NOT EXISTS (SELECT 1 FROM json_each(?) x WHERE NOT EXISTS (SELECT 1 FROM core_task_events WHERE '+where+" AND revision=json_extract(x.value,'$[0]') AND event_id=json_extract(x.value,'$[1]') AND event_json=json_extract(x.value,'$[2]')))",...keys,head.revision,historyJson,...keys);
  const guards=()=>[sessionFence(),
   fence('SELECT 1 FROM core_task_journals WHERE '+where+' AND revision=? AND plan_json=?',...keys,head.revision,head.plan_json),
   exactHistory(),fence('SELECT 1 FROM core_task_budget_policies WHERE '+where+' AND plan_digest=? AND costs_json=? AND policy_digest=?',...keys,planDigest,policy.costs_json,policy.policy_digest),
   fence('SELECT 1 FROM core_action_approvals WHERE '+where+' AND approval_id=? AND proposal_digest=? AND issued_at=? AND expires_at=? AND consumed_at IS NULL',...keys,approvalId,proposalDigest,a.issued_at,a.expires_at)];
  let invoked=false;
  // Capture the existing pool writer's single SQL statement, then execute
  // inside the same D1 batch as all metadata and readback fences.
  const adapter={prepare(sql){return {bind(...args){return {async all(){
   if(invoked)throw Error('agent_budget_repeated_statement');invoked=true;
   const at=clock();
   if(auth?.session?.id!==user||auth?.sessionHash!==sessionHash||dayOf(at)!==day||at<now||!usable(at)||
      JSON.stringify(readQuote())!==JSON.stringify(q))throw Error('agent_budget_intent_changed');
   const [g,u,total,b,,acct,,protect,d,,,,,marker,tracked]=args;
   const prefix=global+':receipt:v2:';
   const nonce=typeof marker==='string'&&marker.startsWith(prefix)&&/^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}):[a-f0-9]{64}$/.exec(marker.slice(prefix.length));
   if(args.length!==15||g!==global||u!==amount||total!==cap||b!==pool||acct!==account||protect!==1||d!==day||tracked!==1||
      !nonce||marker!==prefix+nonce[1]+':'+hash(['provider-reservation-v2',day,[global,pool,account],amount,nonce[1]]))throw Error('agent_budget_statement_mismatch');
   const claim=[...keys,p.stepId,p.expectedRevision,op,budgetBinding,day,'openai',lunaModelId,amount,marker,pricing.rateVersion,pricingDigest];
   const meta=[op,...keys,approvalId,proposalDigest,q.inputBound,q.outputBound];
   const before=guards();
   const output=await db.batch([...before,
    fence('SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM core_task_budget_reservations WHERE '+where+' OR operation_key=?)',...keys,op),
    db.prepare(sql).bind(...args),
    // A cap denial or partial write aborts the entire batch.
    db.prepare("SELECT json(CASE WHEN changes()=4 THEN 'null' ELSE 'agent budget denied' END)"),
    db.prepare('INSERT INTO core_task_budget_reservations(user_id,workspace_id,task_id,step_id,expected_revision,operation_key,binding_digest,day,provider,model_id,reserved_micro_usd,receipt_marker,rate_version,pricing_digest) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(...claim),
    db.prepare('INSERT INTO core_task_budget_account_pins(operation_key,account_subject) VALUES(?,?)').bind(op,account),
    ...(company?company.reserve(op,user,amount,pricing.rateVersion,at):[]),
    db.prepare('INSERT INTO core_agent_budget_bindings(operation_key,user_id,workspace_id,task_id,approval_id,proposal_digest,input_bound,output_bound) VALUES(?,?,?,?,?,?,?,?)').bind(...meta),
    ...guards(),
    fence('SELECT 1 FROM core_task_budget_reservations WHERE '+where+' AND step_id=? AND expected_revision=? AND operation_key=? AND binding_digest=? AND day=? AND provider=? AND model_id=? AND reserved_micro_usd=? AND receipt_marker=? AND rate_version=? AND pricing_digest=?',...claim),
    fence('SELECT 1 FROM core_task_budget_account_pins WHERE operation_key=? AND account_subject=?',op,account),
    fence('SELECT 1 FROM core_agent_budget_bindings WHERE operation_key=? AND '+where+' AND approval_id=? AND proposal_digest=? AND input_bound=? AND output_bound=?',...meta),
    fence('SELECT 1 WHERE (SELECT count(*) FROM daily_usage WHERE day=? AND subject IN (?,?,?) AND typeof(units)=\'integer\' AND units>=? AND units<=9007199254740991)=3 AND EXISTS (SELECT 1 FROM daily_usage WHERE day=? AND subject=? AND units=?)',day,global,pool,account,amount,day,marker,amount)
   ]);
   return output[before.length+1];
  }}}}}};
  const receipt=await reserveProviderBudget({...env,DB:adapter},day,'luna',global,amount,cap,'user','user:'+user,true);
  if(receipt===null)return Object.freeze({status:'budget_denied',authorization:'not_granted'});
  if(!invoked||!receipt?.receipt)throw Error('agent_budget_confirmation_unavailable');
  return Object.freeze({status:'reserved',operationKey:op,reservedMicroUsd:amount,authorization:'not_granted',retryAllowed:false});
 },
 // Only a cancelled-before-start journal may release the existing reservation.
 // The shared recovery implementation proves the complete cancellation history
 // and consumes the marker; the wrapper adds the Agent/session/account binding
 // to the very same D1 transaction, not merely to a preliminary authorization.
 async releaseCancelled(auth,target){
  const user=auth?.session?.id,sessionHash=auth?.sessionHash,p=Object.freeze({...target?.proposal}),approvalId=target?.approvalId;
  const keys=[user,target?.workspaceId,target?.taskId],revision=target?.expectedRevision;
  if(![...keys,approvalId].every(id)||p.userId!==user||p.workspaceId!==keys[1]||p.taskId!==keys[2]||
     !p.action?.startsWith('agent.external.')||p.admissionRef!==agentBudgetOperationKey(p)||
     revision!==p.expectedRevision+1||revision<1||revision>511)throw Error('invalid_agent_budget_release_target');
  const op=p.admissionRef,digest=agentApprovalProposalDigest(p);
  const sessionFence=()=>prepareChatSessionWriteFence(db,user,sessionHash);
  const [initial]=await db.batch([
   db.prepare('SELECT day FROM core_task_budget_reservations WHERE '+where+' AND operation_key=?').bind(...keys,op),sessionFence()
  ]);
  const day=initial.results[0]?.day;
  if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day))throw Error('agent_budget_release_unavailable');
  const account=pool+':account:'+hash([day,'user:'+user,env.USAGE_SALT]);
  const guards=()=>[sessionFence(),
   fence('SELECT 1 FROM core_agent_budget_bindings WHERE operation_key=? AND '+where+' AND approval_id=? AND proposal_digest=?',op,...keys,approvalId,digest),
   fence('SELECT 1 FROM core_action_approvals WHERE '+where+' AND approval_id=? AND proposal_digest=? AND consumed_at IS NULL',...keys,approvalId,digest),
   fence('SELECT 1 FROM core_task_budget_reservations WHERE '+where+' AND operation_key=? AND day=? AND expected_revision=? AND step_id=?',...keys,op,day,p.expectedRevision,p.stepId),
   fence('SELECT 1 FROM core_task_budget_account_pins WHERE operation_key=? AND account_subject=?',op,account)];
  const guarded={prepare:sql=>db.prepare(sql),async batch(statements){
   if(auth?.session?.id!==user||auth?.sessionHash!==sessionHash)throw Error('agent_budget_release_unavailable');
   const before=guards(),result=await db.batch([...before,...statements,...guards()]);
   return result.slice(before.length,before.length+statements.length);
  }};
  return releaseCancelledD1Reservation(guarded,{id:user},{workspaceId:keys[1],taskId:keys[2],expectedRevision:revision},{usageSalt:env.USAGE_SALT,afterRelease:company?()=>company.cancellation(op,user,clock()):null});
 }
 });
}
