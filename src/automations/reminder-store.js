// Isolated D1 reminder service. No HTTP routes, Cron registration, or model calls.
// The future HTTP adapter MUST derive owner from a verified session and consume
// an explicit confirmation receipt before calling createConfirmed or editConfirmed.
import {normalizeReminderSchedule,nextReminderOccurrence} from './reminder-schedule.js';
const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MIN=Date.UTC(2000,0,1),MAX=Date.UTC(2100,0,1);
const MAX_TICK=16, PAGE=50;

function identity(v){if(typeof v!=='string'||!ID.test(v))throw Error('invalid_identity');return v;}
function clock(v){if(!Number.isSafeInteger(v)||v<MIN||v>=MAX)throw Error('invalid_clock');return v;}
function revision(v){if(!Number.isSafeInteger(v)||v<1||v===Number.MAX_SAFE_INTEGER)throw Error('invalid_revision');return v;}
function noteText(v){if(typeof v!=='string'||!v.trim()||v.trim().length>500)throw Error('invalid_note');return v.trim();}
function canonical(input){return JSON.stringify(normalizeReminderSchedule(input));}
function dueAfter(json,now){return nextReminderOccurrence(JSON.parse(json),now);}
async function digest(note,json){const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([1,note,json])));return Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');}
function check(res){if(res?.success!==true)throw Error('reminder_store_unavailable');return res;}
function changes(res){const n=check(res).meta?.changes;if(!Number.isInteger(n)||n<0||n>1)throw Error('reminder_store_unavailable');return n;}
function rows(res,max){const r=check(res).results;if(!Array.isArray(r)||r.length>max)throw Error('reminder_store_unavailable');return r;}

export function createReminderStore(db,{now=Date.now,sessionHash}={}){
 if(typeof db?.prepare!=='function')throw Error('reminder_store_unavailable');
 const t=()=>clock(now());
 const sql=(q,...args)=>db.prepare(q).bind(...args);
 if(sessionHash!==undefined&&(typeof sessionHash!=='string'||!(/^[a-f0-9]{64}$/i).test(sessionHash)))throw Error('invalid_session');
 const sessionGuard=sessionHash===undefined?'':' AND EXISTS (SELECT 1 FROM sessions WHERE user_id=? AND token_hash=? AND expires_at>?)';
 const sessionArgs=(user,at)=>sessionHash===undefined?[]:[user,sessionHash,Math.floor(at/1000)];
 const get=(user,id)=>sql('SELECT * FROM user_reminders WHERE user_id=? AND id=?',identity(user),identity(id)).first();
 const publicRow=r=>{if(!r)return null;const {creation_key,user_id,schedule_json,...rest}=r;return {...rest,schedule:normalizeReminderSchedule(JSON.parse(schedule_json))};};
 const update=async(user,id,expected,state,next,at,fields=null)=>{
  const where=" WHERE user_id=? AND id=? AND revision=? AND state IN ('active','paused')";
  const args=[state,next,at,...(fields?[fields.note,fields.json]:[]),identity(user),identity(id),revision(expected),...sessionArgs(user,at)];
  const res=await sql("UPDATE user_reminders SET state=?,next_due=?,updated_at=?,revision=revision+1"+(fields?",note=?,schedule_json=?":"")+where+sessionGuard,...args).run();
  return changes(res)===1?publicRow(await get(user,id)):null;
 };
 return Object.freeze({
  async createConfirmed(user,id,{note,schedule,expectedDue}){
   identity(user);identity(id);const text=noteText(note),json=canonical(schedule),key=await digest(text,json);
   const old=await get(user,id);
   if(old){if(old.creation_key!==key)throw Error('idempotency_conflict');return publicRow(old);}
   const at=t(),due=dueAfter(json,at);if(due===null)throw Error('no_future_occurrence');
   if(expectedDue!==undefined&&clock(expectedDue)!==due)throw Error('proposal_due_changed');
   check(await sql("INSERT INTO user_reminders(user_id,id,creation_key,note,schedule_json,state,next_due,created_at,updated_at) SELECT ?,?,?,?,?,'active',?,?,? WHERE 1=1"+sessionGuard+" ON CONFLICT(user_id,id) DO NOTHING",user,id,key,text,json,due,at,at,...sessionArgs(user,at)).run());
   const row=await get(user,id);if(!row||row.creation_key!==key)throw Error('idempotency_conflict');return publicRow(row);
  },
  async get(user,id){return publicRow(await get(user,id));},
  async list(user){return rows(await sql('SELECT * FROM user_reminders WHERE user_id=? ORDER BY updated_at DESC,id LIMIT ?',identity(user),PAGE).all(),PAGE).map(publicRow);},
  async pause(user,id,expected){
   const r=await get(user,id);if(!r||r.state!=='active'||r.revision!==revision(expected))return null;
   return update(user,id,expected,'paused',null,t());
  },
  async resume(user,id,expected){
   const r=await get(user,id);if(!r||r.state!=='paused'||r.revision!==revision(expected))return null;
   const at=t(),due=dueAfter(r.schedule_json,Math.max(at,r.last_due??at));if(due===null)throw Error('no_future_occurrence');
   return update(user,id,expected,'active',due,at);
  },
  async cancel(user,id,expected){
   const r=await get(user,id);if(!r||!['active','paused'].includes(r.state)||r.revision!==revision(expected))return null;
   return update(user,id,expected,'cancelled',null,t());
  },
  async editConfirmed(user,id,expected,{note,schedule,expectedDue}){
   const r=await get(user,id);if(!r||!['active','paused'].includes(r.state)||r.revision!==revision(expected))return null;
   const at=t(),text=noteText(note),json=canonical(schedule),due=dueAfter(json,Math.max(at,r.last_due??at));
   if(due===null)throw Error('no_future_occurrence');
   if(expectedDue!==undefined&&clock(expectedDue)!==due)throw Error('proposal_due_changed');
   return update(user,id,expected,r.state,r.state==='active'?due:null,at,{note:text,json});
  },
  // Terminal only; retain a new row until every possible creation proposal expires.
  // RETURNING counts the direct row, not cascading inbox deletions.
  async deleteTerminal(user,id,expected){
   const at=t();
   const result=rows(await sql("DELETE FROM user_reminders WHERE user_id=? AND id=? AND revision=? AND state IN ('completed','cancelled') AND created_at<=?"+sessionGuard+" RETURNING id",identity(user),identity(id),revision(expected),at-5*60*1000,...sessionArgs(user,at)).all(),1);
   return result.length===1&&result[0].id===id;
  },
  async inbox(user){return rows(await sql('SELECT reminder_id,due_at,note,delivered_at,read_at FROM user_reminder_inbox WHERE user_id=? ORDER BY delivered_at DESC,reminder_id,due_at LIMIT ?',identity(user),PAGE).all(),PAGE);},
  async acknowledge(user,id,due){
   const at=t();
   return changes(await sql('UPDATE user_reminder_inbox SET read_at=? WHERE user_id=? AND reminder_id=? AND due_at=? AND read_at IS NULL'+sessionGuard,at,identity(user),identity(id),clock(due),...sessionArgs(user,at)).run())===1;
  }
 });
}

// Internal entrypoint, intentionally safe-off. A tick emits one inbox notification
// per due reminder and advances directly beyond the current clock (no catch-up burst).
// All transitions fence both the revision and exact due occurrence.
export async function tickUserReminders(env,{now=Date.now}={}){
 if(env?.BOR_USER_REMINDERS_ENABLED!=='true'||env?.BOR_USER_REMINDER_TICK_ENABLED!=='true')return null;
 const db=env.DB,at=clock(now());
 if(typeof db?.prepare!=='function')throw Error('reminder_store_unavailable');
 const due=rows(await db.prepare("SELECT user_id,id,schedule_json,next_due,revision FROM user_reminders WHERE state='active' AND next_due<=? ORDER BY next_due,user_id,id LIMIT ?").bind(at,MAX_TICK).all(),MAX_TICK);
 let delivered=0,stale=0,failed=0;
 for(const r of due){
  try{
   const current=clock(r.next_due),rev=revision(r.revision);identity(r.user_id);identity(r.id);
   if(current>at)throw Error('invalid_due');
   const next=dueAfter(r.schedule_json,at);
   // D1 meta.changes can include the inbox trigger write. RETURNING identifies
   // the exact direct schedule row without counting its atomic side effects.
   const result=rows(await db.prepare("UPDATE user_reminders SET last_due=next_due,next_due=?,state=?,updated_at=?,revision=revision+1 WHERE user_id=? AND id=? AND state='active' AND revision=? AND next_due=? AND next_due<=? RETURNING id,last_due").bind(next,next===null?'completed':'active',at,r.user_id,r.id,rev,current,at).all(),1);
   if(result.length===0)stale++;else if(result[0].id===r.id&&result[0].last_due===current)delivered++;else throw Error('reminder_delivery_unconfirmed');
  }catch{failed++;}
 }
 return Object.freeze({scanned:due.length,delivered,stale,failed});
}
