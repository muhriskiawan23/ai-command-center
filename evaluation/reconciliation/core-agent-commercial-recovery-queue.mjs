// Isolated QA observation queue. No settlement, release, dispatch or finalization.
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const op=x=>typeof x==='string'&&/^task-budget:[a-f0-9]{64}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0;
const statuses=['evidence_conflict','intent_without_hold_review','unpinned_hold_review','cancel_proof_recheck_required','unknown_outcome_review','measured_reversal_review','measured_expired_review','measured_posting_recheck_required','measured_ack_recorded','measured_ack_recheck_required','cancel_ack_recorded','cancel_ack_recheck_required','intent_not_found_review','snapshot_changed_review','snapshot_unavailable_review'];
export const recoveryObservationSql=`CREATE TABLE core_agent_commercial_recovery_observations(
 operation_key TEXT NOT NULL REFERENCES core_agent_commercial_intents(operation_key),
 observed_ms INTEGER NOT NULL CHECK(observed_ms>=0),
 status TEXT NOT NULL CHECK(status IN (${statuses.map(s=>"'"+s+"'").join(',')})),
 PRIMARY KEY(operation_key,observed_ms,status)
) STRICT;
CREATE TRIGGER core_agent_recovery_observation_immutable_update BEFORE UPDATE ON core_agent_commercial_recovery_observations BEGIN SELECT RAISE(ABORT,'immutable recovery observation'); END;
CREATE TRIGGER core_agent_recovery_observation_immutable_delete BEFORE DELETE ON core_agent_commercial_recovery_observations BEGIN SELECT RAISE(ABORT,'retained recovery observation'); END;
CREATE TRIGGER core_agent_recovery_observation_no_replace BEFORE INSERT ON core_agent_commercial_recovery_observations WHEN EXISTS(SELECT 1 FROM core_agent_commercial_recovery_observations WHERE operation_key=NEW.operation_key AND observed_ms=NEW.observed_ms AND status=NEW.status) BEGIN SELECT RAISE(IGNORE); END;`;
const safe=status=>Object.freeze({status,dispatchAuthorized:false,debitAuthorized:false,releaseAuthorized:false,taskFinalized:false});
const stmt=(db,sql,...args)=>db.prepare(sql).bind(...args);
export function createNativeCommercialRecoveryQueue({app,reader,rehearsal,fixtureId,clock=Date.now}={}){
 if(rehearsal!==true||!app?.prepare||!reader?.inspect||!hex(fixtureId)||typeof clock!=='function')throw Error('isolated_recovery_queue_required');
 const first=(sql,...args)=>stmt(app,sql,...args).first();
 const marker=async()=> (await first('SELECT fixture_id FROM bor_native_agent_fixture WHERE id=1'))?.fixture_id===fixtureId;
 async function observe(operationKey){
  if(!op(operationKey))return safe('invalid_operation');
  try{
   if(!await marker())return safe('queue_unavailable_review');
   const r=await reader.inspect(operationKey),at=clock();
   if(!time(at)||!statuses.includes(r?.status)||['dispatchAuthorized','debitAuthorized','releaseAuthorized','taskFinalized'].some(k=>r[k]!==false))return safe('queue_unavailable_review');
   const w=await stmt(app,`INSERT OR IGNORE INTO core_agent_commercial_recovery_observations
    SELECT operation_key,?,? FROM core_agent_commercial_intents WHERE operation_key=?
    AND EXISTS(SELECT 1 FROM bor_native_agent_fixture WHERE id=1 AND fixture_id=?)`,at,r.status,operationKey,fixtureId).run();
   if(w?.success!==true||!await marker())return safe('queue_unavailable_review');
   const saved=await first('SELECT 1 AS ok FROM core_agent_commercial_recovery_observations WHERE operation_key=? AND observed_ms=? AND status=?',operationKey,at,r.status);
   return safe(saved?.ok===1?'observation_recorded':'queue_unavailable_review');
  }catch{return safe('queue_unavailable_review');}
 }
 return Object.freeze({observe,async scanPage({after='',limit=20}={}){
  if((after!==''&&!op(after))||!Number.isSafeInteger(limit)||limit<1||limit>50)return Object.freeze({status:'invalid_page',items:[],next:null});
  try{
   if(!await marker())throw Error('wrong fixture');
   const p=await stmt(app,'SELECT operation_key FROM core_agent_commercial_intents WHERE operation_key>? ORDER BY operation_key LIMIT ?',after,limit+1).all();
   if(p?.success!==true||!Array.isArray(p.results)||p.results.length>limit+1||p.results.some((x,i)=>!op(x.operation_key)||x.operation_key<=(i?p.results[i-1].operation_key:after)))throw Error('bad page');
   const items=[];
   for(const {operation_key} of p.results.slice(0,limit))items.push({operationKey:operation_key,...await observe(operation_key)});
   // Do not advance the cursor past a failed observation; retry the page safely.
   const failed=items.some(x=>x.status!=='observation_recorded');
   return {status:failed?'page_review_required':'page_observed',items,next:failed?after:p.results.length>limit?items.at(-1).operationKey:null};
  }catch{return {status:'page_review_required',items:[],next:after};}
 }});
}
