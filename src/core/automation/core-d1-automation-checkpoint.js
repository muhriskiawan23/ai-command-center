// Internal durable tick coordination, evaluated locally. No cron is registered.
// A failed or abandoned invocation leaves the lease to expire; a retry starts
// from the last committed cursor. The enqueue transaction prevents duplicates.
import {tickD1AutomationReviews,AUTOMATION_TICK_BUDGETS} from './core-d1-automation-tick.js';
import {releaseWithRetention} from './core-d1-automation-retention.js';
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799;
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
function parseCursor(text){
 if(text===null)return null;
 if(typeof text!=='string'||text.length>600)throw Error('invalid_tick_checkpoint');
 const value=JSON.parse(text);
 if(!Array.isArray(value)||value.length!==4||!time(value[0])||!value.slice(1).every(id)||JSON.stringify(value)!==text)throw Error('invalid_tick_checkpoint');
 return value;
}
export async function runD1AutomationCheckpoint(env,{now=()=>Math.floor(Date.now()/1000),budget='v2'}={}){
 if(env.BOR_CORE_AUTOMATIONS_ENABLED!=='true'||env.BOR_CORE_AUTOMATION_TICK_ENABLED!=='true')return null;
 if(!Object.hasOwn(AUTOMATION_TICK_BUDGETS,budget))throw Error('invalid_tick_budget');
 const retentionProfile=env.BOR_CORE_AUTOMATION_RETENTION_ENABLED;
 if(retentionProfile!==undefined&&retentionProfile!=='false'&&retentionProfile!=='cursor-v1')throw Error('invalid_retention_profile');
 const db=env.DB,t=now();
 if(typeof db?.prepare!=='function'||typeof db?.batch!=='function'||!time(t)||!time(t+90))throw Error('automation_tick_unavailable');
 const p=(sql,...args)=>db.prepare(sql).bind(...args);
 const old=await p('SELECT generation,cursor_json,lease_id,lease_until FROM core_automation_tick_state WHERE id=1').first();
 if(!old||!Number.isSafeInteger(old.generation)||old.generation<0||old.generation===Number.MAX_SAFE_INTEGER||!(old.lease_id===null&&old.lease_until===null||id(old.lease_id)&&time(old.lease_until)))throw Error('invalid_tick_checkpoint');
 const cursor=parseCursor(old.cursor_json);
 if(old.lease_until!==null&&old.lease_until>t)return Object.freeze({status:'busy'});
 const lease='tick:'+crypto.randomUUID(),until=t+90,g=old.generation+1;
 const guard=(condition,...args)=>p(`SELECT json(CASE WHEN (${condition}) THEN 'null' ELSE 'tick checkpoint conflict' END)`,...args);
 const exact='id=1 AND generation=? AND cursor_json IS ? AND lease_id IS ? AND lease_until IS ?';
 const retentionSchemaFence=retentionProfile==='cursor-v1'&&t>=86400?' AND EXISTS (SELECT 1 FROM core_automation_retention_cursor WHERE id=1)':'';
 async function batch(statements){const results=await db.batch(statements);if(!Array.isArray(results)||results.length!==statements.length||!results.every(x=>x?.success===true))throw Error('tick_checkpoint_unconfirmed');}
 await batch([
  p(`UPDATE core_automation_tick_state SET generation=?,lease_id=?,lease_until=? WHERE ${exact} AND unixepoch()>=? AND unixepoch()<=? AND (lease_until IS NULL OR lease_until<=unixepoch())`,g,lease,until,old.generation,old.cursor_json,old.lease_id,old.lease_until,t,t+5),
  guard(`EXISTS (SELECT 1 FROM core_automation_tick_state WHERE ${exact})${retentionSchemaFence}`,g,old.cursor_json,lease,until)
 ]);
 const out=await tickD1AutomationReviews(env,{cursor,now:()=>t,budget,checkpoint:Object.freeze({generation:g,cursorJson:old.cursor_json,leaseId:lease,leaseUntil:until})});
 if(!out)throw Error('tick_checkpoint_unconfirmed');
 const next=out.nextCursor===null?null:JSON.stringify(out.nextCursor);parseCursor(next);
 if(retentionProfile==='cursor-v1'&&t>=86400){
  await releaseWithRetention(db,t,{generation:g,leaseId:lease,leaseUntil:until,expectedCursor:old.cursor_json,nextCursor:next});
 }else{
  await batch([
   p(`UPDATE core_automation_tick_state SET cursor_json=?,lease_id=NULL,lease_until=NULL WHERE ${exact} AND unixepoch()>=? AND unixepoch()<?`,next,g,old.cursor_json,lease,until,t,until),
   guard(`EXISTS (SELECT 1 FROM core_automation_tick_state WHERE ${exact}) AND unixepoch()>=? AND unixepoch()<?`,g,next,null,null,t,until)
  ]);
 }
 // Cursor/owner identities are kept internal, not returned in summary.
 return Object.freeze({status:'completed',scanned:out.scanned,created:out.created,replayed:out.replayed,blocked:out.blocked,unconfirmed:out.unconfirmed});
}
