// QA-only scheduled entrypoint. Source anchor is the parent containing the
// application and Agent continuation. Deployment manifest must attest the
// complete bundle (including this entrypoint) separately; never treat it as
// a self-referential commit or a release approval.
import {runScenario,CONTROL_SQL} from './hosted-app-capabilities-worker.mjs';
import {runHostedDurableAgentContinuation} from './hosted-durable-agent-continuation.mjs';
export {CONTROL_SQL};
export const SOURCE_ANCHOR='61c4e2574de8be3935f263dbd7b86b8134dde329';
const extras=['core_task_outbox','core_action_approvals','core_agent_effect_observations','core_agent_fixture_effects'];
const stmt=(db,sql,...args)=>db.prepare(sql).bind(...args);
const confirmed=r=>r?.success===true&&r.meta?.changes===1;
export async function runAgentPrivateTick(controller,env,now=Date.now()){
 if(controller?.cron!=='* * * * *'||!Number.isSafeInteger(now)||!env?.DB||Object.keys(env).some(k=>k!=='DB'))return;
 const db=env.DB;
 const gate=await stmt(db,'SELECT candidate,mode,expires_at FROM hosted_app_qa_control WHERE id=1').first();
 if(gate?.candidate!==SOURCE_ANCHOR||gate.mode!=='armed'||!Number.isSafeInteger(gate.expires_at)||gate.expires_at<=now||gate.expires_at-now>15*60000)return;
 const claim=await stmt(db,"UPDATE hosted_app_qa_control SET mode='running' WHERE id=1 AND candidate=? AND mode='armed' AND expires_at>? AND expires_at<=?",SOURCE_ANCHOR,now,now+15*60000).run();
 if(!confirmed(claim))return;
 let state='failed',phase='schema_preflight',evidence={candidate:SOURCE_ANCHOR,scope:'actual-app-router-six-capabilities-plus-durable-agent-synthetic-only',providerInvocation:false};
 try{
  for(const table of extras){const count=await stmt(db,'SELECT COUNT(*) n FROM '+table).first();if(count?.n!==0)throw Error('nonempty_agent_fixture');}
  const trigger=await stmt(db,"SELECT COUNT(*) n FROM sqlite_master WHERE type='trigger' AND name='core_task_event_outbox' AND tbl_name='core_task_events'").first();
  if(trigger?.n!==1)throw Error('missing_outbox_trigger');
  phase='scenario';let agent;
  const result=await runScenario(db,{localContinuation:async context=>{agent=await runHostedDurableAgentContinuation(context);}});
  phase='evidence';
  if(agent?.cases?.length!==12||agent.externalDispatch!==false||result.syntheticProviders!==true||result.sessionCleanupVerified!==true||result.activeScheduleCleanupVerified!==true)throw Error('unconfirmed_agent_evidence');
  evidence={...evidence,...result,agentCases:agent.cases,agentScope:'multi-agent-chat-and-durable-agent-synthetic-fixture',unproven:['BOR Forge','External Agent dispatch'],externalAgentDispatch:false};state='passed';
 }catch{evidence.reason='qa_'+phase+'_failed';}
 const write=await stmt(db,"UPDATE hosted_app_qa_control SET mode=?,expires_at=0,evidence_json=? WHERE id=1 AND candidate=? AND mode='running'",state,JSON.stringify(evidence),SOURCE_ANCHOR).run();
 if(!confirmed(write))throw Error('qa_evidence_unconfirmed');
}
export default {async fetch(){return new Response(null,{status:404})},async scheduled(controller,env){await runAgentPrivateTick(controller,env)}};
