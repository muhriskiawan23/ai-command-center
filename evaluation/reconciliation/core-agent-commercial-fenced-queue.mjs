// QA-only; bounded sweep watermark and one immutable observation per key/epoch.
const op=x=>typeof x==='string'&&/^task-budget:[a-f0-9]{64}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0;
const flags=Object.freeze({dispatchAuthorized:false,debitAuthorized:false,releaseAuthorized:false,taskFinalized:false});
const statuses=['evidence_conflict','intent_without_hold_review','unpinned_hold_review','cancel_proof_recheck_required','unknown_outcome_review','measured_reversal_review','measured_expired_review','measured_posting_recheck_required','measured_ack_recorded','measured_ack_recheck_required','cancel_ack_recorded','cancel_ack_recheck_required','intent_not_found_review','snapshot_changed_review','snapshot_unavailable_review'];
export const fencedQueueSql=`CREATE TABLE core_agent_recovery_sweeps(epoch INTEGER PRIMARY KEY CHECK(epoch>=0),upper_key TEXT NOT NULL) STRICT;
CREATE TABLE core_agent_recovery_epoch_observations(epoch INTEGER NOT NULL REFERENCES core_agent_recovery_sweeps(epoch),operation_key TEXT NOT NULL REFERENCES core_agent_commercial_intents(operation_key),observed_ms INTEGER NOT NULL CHECK(observed_ms>=0),status TEXT NOT NULL CHECK(status IN (${statuses.map(s=>"'"+s+"'").join(',')})),PRIMARY KEY(epoch,operation_key)) STRICT;
${['core_agent_recovery_sweeps','core_agent_recovery_epoch_observations'].map(table=>`CREATE TRIGGER ${table}_no_update BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT,'immutable recovery evidence'); END;
CREATE TRIGGER ${table}_no_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT,'retained recovery evidence'); END;`).join('\n')}
CREATE TRIGGER core_agent_sweep_no_replace BEFORE INSERT ON core_agent_recovery_sweeps WHEN EXISTS(SELECT 1 FROM core_agent_recovery_sweeps WHERE epoch=NEW.epoch) BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER core_agent_epoch_observation_no_replace BEFORE INSERT ON core_agent_recovery_epoch_observations WHEN EXISTS(SELECT 1 FROM core_agent_recovery_epoch_observations WHERE epoch=NEW.epoch AND operation_key=NEW.operation_key) BEGIN SELECT RAISE(IGNORE); END;`;
export function createFencedRecoveryQueue({app,reader,rehearsal,fixtureId,clock=Date.now}={}){
 if(rehearsal!==true||!app?.prepare||typeof reader?.inspect!=='function'||typeof fixtureId!=='string'||!/^[a-f0-9]{64}$/.test(fixtureId)||typeof clock!=='function')throw Error('isolated_fenced_queue_required');
 const stmt=(sql,...args)=>app.prepare(sql).bind(...args);
 const fence=`EXISTS(SELECT 1 FROM core_agent_recurring_worker w JOIN bor_native_agent_fixture f ON f.id=1 WHERE w.id=1 AND w.epoch=? AND w.cursor=? AND w.token=? AND w.state='running' AND w.lease_until_ms>? AND f.fixture_id=?)`;
 return Object.freeze({async scanPage({after='',limit=20,epoch,token}={}){
  const fail=()=>({status:'page_review_required',items:[],next:after});
  if((after!==''&&!op(after))||!Number.isInteger(limit)||limit<1||limit>50||!time(epoch)||typeof token!=='string'||!token)return fail();
  const args=at=>[epoch,after,token,at,fixtureId];
  try{
   const now=clock();if(!time(now))return fail();
   // Capture a stable upper key once. New larger keys wait for the next sweep.
   const opened=await stmt(`INSERT OR IGNORE INTO core_agent_recovery_sweeps SELECT ?,COALESCE(MAX(operation_key),'') FROM core_agent_commercial_intents HAVING ${fence}`,epoch,...args(now)).run();
   if(opened?.success!==true)return fail();
   const sweep=await stmt(`SELECT upper_key FROM core_agent_recovery_sweeps WHERE epoch=? AND ${fence}`,epoch,...args(now)).first();
   if(!sweep||(sweep.upper_key!==''&&!op(sweep.upper_key)))return fail();
   const page=await stmt('SELECT operation_key FROM core_agent_commercial_intents WHERE operation_key>? AND operation_key<=? ORDER BY operation_key LIMIT ?',after,sweep.upper_key,limit+1).all();
   if(page?.success!==true||!Array.isArray(page.results)||page.results.length>limit+1||page.results.some((x,i)=>!op(x.operation_key)||x.operation_key>(sweep.upper_key)||x.operation_key<=(i?page.results[i-1].operation_key:after)))return fail();
   const items=[];
   for(const {operation_key:k} of page.results.slice(0,limit)){
    let at=clock();if(!time(at)||at<now)return fail();
    const existing=()=>stmt(`SELECT status FROM core_agent_recovery_epoch_observations WHERE epoch=? AND operation_key=? AND ${fence}`,epoch,k,...args(at)).first();
    let row=await existing();
    if(!row){
     const r=await reader.inspect(k);at=clock();if(!time(at)||at<now||!statuses.includes(r?.status)||Object.keys(flags).some(f=>r[f]!==false))return fail();
     const w=await stmt(`INSERT OR IGNORE INTO core_agent_recovery_epoch_observations SELECT ?,operation_key,?,? FROM core_agent_commercial_intents WHERE operation_key=? AND ${fence}`,epoch,at,r.status,k,...args(at)).run();
     if(w?.success!==true)return fail();row=await existing();
    }
    if(!row||!statuses.includes(row.status))return fail();
    items.push({operationKey:k,status:'observation_recorded',...flags});
   }
   const end=clock();if(!time(end)||end<now||!(await stmt(`SELECT 1 AS ok WHERE ${fence}`,...args(end)).first())?.ok)return fail();
   return {status:'page_observed',items,next:page.results.length>limit?items.at(-1).operationKey:null};
  }catch{return fail();}
 }});
}
