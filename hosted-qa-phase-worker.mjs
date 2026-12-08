// Isolated private hosted QA; only synthetic fixtures, no AI binding or network.
// Each tick claims at most one new phase atomically. A failed or interrupted
// phase remains terminal/ambiguous and prevents all subsequent phases.
import fixture from './tools/recovery/billing-native-fixture-worker.mjs';
const PHASES=['phase-one','phase-two','phase-core','phase-typed','phase-mixed','phase-gateway','phase-outbox','phase-outbox-recovery'];
const EXPECTED=[7,7,4,3,3,2,1,2];
const CANDIDATE='060a2ba6439ec6e6e92d228cb0b4396696b75f28';
const hidden=()=>new Response(null,{status:404});
export function nextPrivatePhase(rows){
 if(!Array.isArray(rows)||rows.length>PHASES.length)return null;
 const seen=new Map();
 for(const r of rows){
  if(!PHASES.includes(r.phase)||seen.has(r.phase)||r.state!=='passed')return null;
  seen.set(r.phase,r.state);
 }
 for(let i=0;i<rows.length;i++)if(!seen.has(PHASES[i]))return null;
 return PHASES[rows.length]??null;
}
export async function runPrivateTick(controller,env,runFixture=fixture.fetch,now=Date.now()){
 if(controller?.cron!=='* * * * *'||!env?.DB||env.AI!==undefined||!Number.isSafeInteger(now))return;
 const db=env.DB;
 const gate=await db.prepare("SELECT mode,expires_at FROM hosted_qa_private_control WHERE id=1").first();
 if(gate?.mode!=='synthetic'||!Number.isSafeInteger(gate.expires_at)||now>=gate.expires_at)return;
 const rows=(await db.prepare('SELECT phase,state FROM hosted_qa_runs').all()).results;
 const phase=nextPrivatePhase(rows);
 if(!phase)return;
 // A concurrent event cannot claim a different phase: exact predecessor count,
 // active arm and absence of any non-passed row are checked in the same INSERT.
 const claim=await db.prepare(`INSERT OR IGNORE INTO hosted_qa_runs(phase,state)
 SELECT ?,'started' WHERE EXISTS(SELECT 1 FROM hosted_qa_private_control WHERE id=1 AND mode='synthetic' AND expires_at>?)
 AND (SELECT COUNT(*) FROM hosted_qa_runs)=?
 AND NOT EXISTS(SELECT 1 FROM hosted_qa_runs WHERE state<>'passed')`).bind(phase,now,rows.length).run();
 if(claim.meta?.changes!==1)return;
 const evidence={candidate:CANDIDATE,mode:'private-cron-phase',hosted:true,remoteDatabase:true,providerInvoked:false,phase,scheduledTime:controller.scheduledTime??null};
 let state='failed';
 try{
  const response=await runFixture(new Request('https://qa.invalid/'+phase,{method:'POST'}),{DB:db});
  const result=await response.json();
  if(!response.ok||!Array.isArray(result.cases)||result.cases.length!==EXPECTED[PHASES.indexOf(phase)]||result.providerBindings!==0)throw Error('fixture_phase_failed');
  evidence.cases=result.cases;evidence.syntheticInvocations=result.syntheticInvocations;
  state='passed';
 }catch(e){evidence.reason=String(e?.message??e).slice(0,160);}
 const finish=await db.prepare("UPDATE hosted_qa_runs SET state=?,evidence_json=? WHERE phase=? AND state='started'").bind(state,JSON.stringify(evidence),phase).run();
 if(finish.meta?.changes!==1)throw Error('private_phase_evidence_unconfirmed');
}
export default {async fetch(){return hidden()},async scheduled(controller,env){await runPrivateTick(controller,env);}};
