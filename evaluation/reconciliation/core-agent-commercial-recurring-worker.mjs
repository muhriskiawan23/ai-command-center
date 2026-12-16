// QA-only recurring observation worker. No provider or commercial writes.
import {randomUUID} from 'node:crypto';
const op=x=>typeof x==='string'&&/^task-budget:[a-f0-9]{64}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=Number.MAX_SAFE_INTEGER-900000;
const flags=Object.freeze({dispatchAuthorized:false,debitAuthorized:false,releaseAuthorized:false,taskFinalized:false});
const result=status=>Object.freeze({status,...flags});
export const recurringWorkerSql=`CREATE TABLE core_agent_recurring_worker(
 id INTEGER PRIMARY KEY CHECK(id=1),epoch INTEGER NOT NULL DEFAULT 0 CHECK(epoch BETWEEN 0 AND 9007199254740991),
 cursor TEXT NOT NULL DEFAULT '',attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
 next_ms INTEGER NOT NULL DEFAULT 0,lease_until_ms INTEGER NOT NULL DEFAULT 0,token TEXT,
 state TEXT NOT NULL DEFAULT 'ready' CHECK(state IN ('ready','running','manual_review'))
) STRICT;
INSERT INTO core_agent_recurring_worker(id) VALUES(1);`;
export function createRecurringRecoveryWorker({app,queue,rehearsal,fixtureId,clock=Date.now,limit=20,intervalMs=300000}={}){
 if(rehearsal!==true||!app?.prepare||typeof queue?.scanPage!=='function'||typeof fixtureId!=='string'||!/^[a-f0-9]{64}$/.test(fixtureId)||typeof clock!=='function'||!Number.isInteger(limit)||limit<1||limit>50||!Number.isInteger(intervalMs)||intervalMs<60000||intervalMs>900000)throw Error('isolated_recurring_worker_required');
 const stmt=(sql,...args)=>app.prepare(sql).bind(...args);
 const guard='EXISTS(SELECT 1 FROM bor_native_agent_fixture WHERE id=1 AND fixture_id=?)';
 const read=()=>stmt('SELECT * FROM core_agent_recurring_worker WHERE id=1 AND '+guard,fixtureId).first();
 const changed=w=>w?.success===true&&w.meta?.changes===1;
 return Object.freeze({async tick(){
  try{
   const now=clock();if(!time(now))return result('worker_unavailable');
   const old=await read();if(!old)return result('worker_unavailable');
   if(old.state==='manual_review')return result('manual_review');
   if(now<old.next_ms||now<old.lease_until_ms)return result('not_due');
   const fence='id=1 AND epoch=? AND cursor=? AND attempts=? AND state=? AND token IS ? AND next_ms<=? AND lease_until_ms<=? AND '+guard;
   const args=[old.epoch,old.cursor,old.attempts,old.state,old.token,now,now,fixtureId];
   if(old.attempts>=5||old.epoch>=Number.MAX_SAFE_INTEGER){
    const w=await stmt("UPDATE core_agent_recurring_worker SET state='manual_review',token=NULL,lease_until_ms=0 WHERE "+fence,...args).run();
    return result(changed(w)?'manual_review':'not_claimed');
   }
   const token=randomUUID();
   const w=await stmt("UPDATE core_agent_recurring_worker SET state='running',token=?,lease_until_ms=?,attempts=attempts+1 WHERE "+fence,token,now+60000,...args).run();
   if(!changed(w))return result('not_claimed');
   const claim=await read();if(claim?.token!==token||claim.epoch!==old.epoch)return result('lease_lost');
   let page;try{page=await queue.scanPage({after:claim.cursor,limit,epoch:claim.epoch,token});}catch{}
   const items=page?.items;
   const ok=page?.status==='page_observed'&&Array.isArray(items)&&items.length<=limit&&Array.from({length:items.length},(_,i)=>i).every(i=>Object.hasOwn(items,i)&&items[i]&&op(items[i].operationKey)&&items[i].operationKey>(i?items[i-1].operationKey:claim.cursor)&&items[i].status==='observation_recorded'&&Object.keys(flags).every(k=>items[i][k]===false))&&(page.next===null||(items.length===limit&&page.next===items.at(-1).operationKey));
   const at=clock();if(!time(at)||at<now||at>=claim.lease_until_ms)return result('lease_lost');
   const done=ok&&page.next===null;
   const state=!ok&&claim.attempts>=5?'manual_review':'ready';
   const next=ok?(done?at+intervalMs:at):at+Math.min(60000*2**(claim.attempts-1),900000);
   const saved=await stmt(`UPDATE core_agent_recurring_worker SET epoch=?,cursor=?,attempts=?,next_ms=?,lease_until_ms=0,token=NULL,state=? WHERE id=1 AND epoch=? AND cursor=? AND token=? AND state='running' AND lease_until_ms>? AND ${guard}`,done?claim.epoch+1:claim.epoch,ok?(done?'':page.next):claim.cursor,ok?0:claim.attempts,next,state,claim.epoch,claim.cursor,token,at,fixtureId).run();
   return result(changed(saved)?(done?'sweep_complete':ok?'page_complete':state==='manual_review'?state:'retry_scheduled'):'lease_lost');
  }catch{return result('worker_unavailable');}
 }});
}
