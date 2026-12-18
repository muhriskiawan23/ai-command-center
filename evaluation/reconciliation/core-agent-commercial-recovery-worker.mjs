// QA-only observation worker. No commercial writes or provider execution.
import {randomUUID} from 'node:crypto';
const key=x=>typeof x==='string'&&/^task-budget:[a-f0-9]{64}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=Number.MAX_SAFE_INTEGER-900000;
const flags={dispatchAuthorized:false,debitAuthorized:false,releaseAuthorized:false,taskFinalized:false};
const result=status=>Object.freeze({status,...flags});
export const recoveryWorkerSql=`CREATE TABLE core_agent_recovery_worker(
 id INTEGER PRIMARY KEY CHECK(id=1),cursor TEXT NOT NULL DEFAULT '',attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
 next_ms INTEGER NOT NULL DEFAULT 0,lease_until_ms INTEGER NOT NULL DEFAULT 0,token TEXT,
 state TEXT NOT NULL DEFAULT 'ready' CHECK(state IN ('ready','running','complete','manual_review'))
) STRICT;
INSERT INTO core_agent_recovery_worker(id) VALUES(1);`;
export function createNativeRecoveryWorker({app,queue,rehearsal,fixtureId,clock=Date.now,limit=20}={}){
 if(rehearsal!==true||!app?.prepare||!queue?.scanPage||typeof fixtureId!=='string'||!/^[a-f0-9]{64}$/.test(fixtureId)||typeof clock!=='function'||!Number.isInteger(limit)||limit<1||limit>50)throw Error('isolated_recovery_worker_required');
 const stmt=(sql,...args)=>app.prepare(sql).bind(...args);
 const guard='EXISTS(SELECT 1 FROM bor_native_agent_fixture WHERE id=1 AND fixture_id=?)';
 const read=()=>stmt('SELECT * FROM core_agent_recovery_worker WHERE id=1 AND '+guard,fixtureId).first();
 const changed=w=>w?.success===true&&w.meta?.changes===1;
 return Object.freeze({async tick(){
  try{
   const now=clock();if(!time(now))return result('worker_unavailable');
   const old=await read();if(!old)return result('worker_unavailable');
   if(old.state==='complete'||old.state==='manual_review')return result(old.state);
   if(now<old.next_ms||now<old.lease_until_ms)return result('not_due');
   if(old.attempts>=5){const w=await stmt('UPDATE core_agent_recovery_worker SET state=\'manual_review\',token=NULL,lease_until_ms=0 WHERE id=1 AND attempts>=5 AND lease_until_ms<=? AND '+guard,now,fixtureId).run();return result(changed(w)?'manual_review':'worker_unavailable');}
   const token=randomUUID();
   const w=await stmt(`UPDATE core_agent_recovery_worker SET state='running',token=?,lease_until_ms=?,attempts=attempts+1 WHERE id=1 AND state IN ('ready','running') AND attempts<5 AND next_ms<=? AND lease_until_ms<=? AND ${guard}`,token,now+60000,now,now,fixtureId).run();
   if(!changed(w))return result('not_claimed');
   const claim=await read();if(claim?.token!==token)return result('lease_lost');
   let page;try{page=await queue.scanPage({after:claim.cursor,limit});}catch{}
   const items=page?.items;
   const ok=page?.status==='page_observed'&&Array.isArray(items)&&items.length<=limit&&items.every((x,i)=>key(x.operationKey)&&x.operationKey>(i?items[i-1].operationKey:claim.cursor)&&x.status==='observation_recorded'&&Object.keys(flags).every(k=>x[k]===false))&&(page.next===null||(items.length===limit&&page.next===items.at(-1).operationKey));
   const at=clock();if(!time(at)||at<now||at>=claim.lease_until_ms)return result('lease_lost');
   const state=ok?(page.next===null?'complete':'ready'):(claim.attempts>=5?'manual_review':'ready');
   const next=ok?at:at+Math.min(60000*2**(claim.attempts-1),900000);
   const saved=await stmt(`UPDATE core_agent_recovery_worker SET cursor=?,attempts=?,next_ms=?,lease_until_ms=0,token=NULL,state=? WHERE id=1 AND token=? AND lease_until_ms>? AND ${guard}`,ok?(page.next??items.at(-1)?.operationKey??claim.cursor):claim.cursor,ok?0:claim.attempts,next,state,token,at,fixtureId).run();
   return result(changed(saved)?(ok?state:state==='manual_review'?state:'retry_scheduled'):'lease_lost');
  }catch{return result('worker_unavailable');}
 }});
}
