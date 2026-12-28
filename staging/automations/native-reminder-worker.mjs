// Local-only synthetic worker for native workerd + D1 verification.
// Never register this as a deployment entrypoint. No external calls or real data.
import {createReminderStore} from '../../src/automations/reminder-store.js';
import {maybeHandleLibraryReminderScheduled} from '../../src/automations/reminder-runtime.js';
import {resolveCompactReleaseEnv} from '../../src/core/compact-release-config.js';
const owners=['local-reminder-owner-a','local-reminder-owner-b'];
const hashes=['a'.repeat(64),'b'.repeat(64)];
const ids=['8348c14a-ef29-4a82-bad9-27236ee4dd21','8348c14a-ef29-4a82-bad9-27236ee4dd22'];
const response=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const local=env=>env.BOR_REMINDER_NATIVE_LOCAL_ONLY==='synthetic_v1';
export default {
 async fetch(request,env){
  if(!local(env))return response({error:'local_only'},404);
  const path=new URL(request.url).pathname;
  if(path==='/health'){const config=resolveCompactReleaseEnv(env);return response({ok:true,syntheticOnly:true,remindersEnabled:config.BOR_USER_REMINDERS_ENABLED==='true',tickEnabled:config.BOR_USER_REMINDER_TICK_ENABLED==='true'});}
  if(path==='/migration-state'){
   const legacy=(await env.DB.prepare('SELECT name FROM d1_migrations ORDER BY id').all()).results.map(r=>r.name);
   const reminder=(await env.DB.prepare('SELECT name FROM bor_reminder_migrations ORDER BY id').all()).results.map(r=>r.name);
   const columns=(await env.DB.prepare("PRAGMA table_info('messages')").all()).results;
   const ownerIndex=await env.DB.prepare("SELECT name FROM sqlite_master WHERE name='idx_conversations_chat_files_owner'").first();
   const chat=await env.DB.prepare("SELECT content FROM chat_files WHERE conversation_id='migration-witness-chat'").first();
   const message=await env.DB.prepare("SELECT content FROM messages WHERE conversation_id='migration-witness-chat'").first();
   const integrity=(await env.DB.prepare('PRAGMA foreign_key_check').all()).results;
   return response({legacyLedger:legacy,reminderLedger:reminder,chatFile:chat?.content,message:message?.content,journalColumn:columns.some(r=>r.name==='journal_message_id'),fileOwnerIndex:!!ownerIndex,foreignKeyIssues:integrity.length});
  }
  if(path==='/seed'&&request.method==='POST'){
   const current=Math.floor(Date.now()/60000)*60000,at=current-120000,due=current-60000;
   const date=new Date(due).toISOString();
   const schedule={frequency:'once',date:date.slice(0,10),time:date.slice(11,16),timezone:'UTC'};
   for(let i=0;i<owners.length;i++){
    await env.DB.prepare('INSERT INTO users(id,email,name,created_at,updated_at) VALUES(?,?,?,?,?)').bind(owners[i],`local${i}@example.test`,'Synthetic only',Math.floor(at/1000),Math.floor(at/1000)).run();
    await env.DB.prepare('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)').bind(hashes[i],owners[i],Math.floor(Date.now()/1000)+3600,Math.floor(at/1000)).run();
    const store=createReminderStore(env.DB,{now:()=>at,sessionHash:hashes[i]});
    const made=await store.createConfirmed(owners[i],ids[i],{note:`Synthetic reminder ${i}`,schedule,expectedDue:due});
    if(made.next_due!==due)throw Error('due mismatch');
   }
   return response({due});
  }
  if(path==='/state'){
   const accounts=[];for(let i=0;i<owners.length;i++){
    const store=createReminderStore(env.DB,{sessionHash:hashes[i]});
    accounts.push({reminders:await store.list(owners[i]),inbox:await store.inbox(owners[i])});
   }
   return response({accounts});
  }
  if(path==='/ack'&&request.method==='POST'){
   const store=createReminderStore(env.DB,{sessionHash:hashes[0]});
   const row=(await store.inbox(owners[0]))[0];
   if(!row)return response({error:'missing_inbox'},409);
   const cross=await store.acknowledge(owners[1],row.reminder_id,row.due_at);
   const own=await store.acknowledge(owners[0],row.reminder_id,row.due_at);
   return response({cross,own});
  }
  return response({error:'not_found'},404);
 },
 scheduled(event,env,ctx){
  if(!local(env))return;
  maybeHandleLibraryReminderScheduled(event,resolveCompactReleaseEnv(env),ctx,()=>{throw Error('unexpected synthetic Library sweep');});
 }
};
