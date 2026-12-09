import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {prepareChatSessionWriteFence} from '../src/core/chat-session-write.js';
import {deleteConversationWithStudioCleanup,prepareStudioCleanup} from '../src/core/studio-cleanup.js';

// Local SQLite regression only. Emulate total_changes metadata, not Workers/D1 transport.
const hash='a'.repeat(64),otherHash='b'.repeat(64),digest='c'.repeat(64);
function fixture(t){
 const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());raw.exec('PRAGMA foreign_keys=ON');
 const apply=p=>raw.exec(readFileSync(new URL('../'+p,import.meta.url),'utf8'));
 for(const name of readdirSync(new URL('../migrations/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())apply('migrations/'+name);
 for(const name of ['workspace-schema','task-journal','artifact-handoff','research-evidence','chat-research','studio-reports','automation-schedule','automation-consent'])apply('evaluation/core-'+name+'.sql');
 apply('staging/core-chat-workspace-memory.sql');apply('staging/core-studio-cleanup-queue.sql');
 const run=(sql,...v)=>raw.prepare(sql).run(...v),get=(sql,...v)=>raw.prepare(sql).get(...v);
 const at=get('SELECT unixepoch() n').n;
 for(const [u,h] of [['alice',hash],['bob',otherHash]]){
  run('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)',u,u+'@example.invalid',at,at);
  run('INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)',h,u,at,at+600);
 }
 function seed(u,c,m){
  const w='chat:'+c,p='research-'+m,s='studio-'+m,r='report-'+m,a='research-artifact-'+m,b='studio-artifact-'+m,auto='automation-'+m;
  run('INSERT INTO conversations(id,user_id,created_at,updated_at) VALUES(?,?,?,?)',c,u,at,at);
  run("INSERT INTO messages(id,conversation_id,user_id,role,content,created_at) VALUES(?,?,?,'assistant','synthetic',?)",m,c,u,at);
  run('INSERT INTO core_workspaces VALUES(?,?,?,?)',w,u,'Synthetic',at);
  for(const id of [p,s,r,auto]){
   run('INSERT INTO core_tasks VALUES(?,?,?,?,?)',id,u,w,id,at);
   run('INSERT INTO core_task_journals VALUES(?,?,?,?,1)',u,w,id,'[]');
   run('INSERT INTO core_task_events VALUES(?,?,?,1,?,?)',u,w,id,'fixture','{}');
  }
  for(const [id,task,kind] of [[a,p,'research'],[b,r,'document']]){
   run('INSERT INTO core_artifacts VALUES(?,?,?,?,?,?)',id,u,w,task,kind,at);
   run('INSERT INTO core_artifact_versions VALUES(?,?,?,1,?,1,?)',u,w,id,task,digest);
  }
  run('INSERT INTO core_research_evidence VALUES(?,?,?,1,?)',u,w,a,'{}');
  run('INSERT INTO core_chat_research VALUES(?,?,?,?,?,?,?,?)',m,u,c,w,p,s,a,digest);
  run('INSERT INTO core_studio_reports VALUES(?,?,?,1,?,?,?,1,?,?)',u,w,b,r,m,a,digest,'synthetic report');
  run('INSERT INTO core_chat_workspace_memory_settings VALUES(?,?,?,1,?)',u,w,c,at);
  run('INSERT INTO core_chat_workspace_memories VALUES(?,?,?,?,?)','memory-'+m,u,w,'synthetic memory',at);
  run('INSERT INTO core_automation_schedules VALUES(?,?,?,1,?,60,?,0)',u,w,'schedule-'+m,'consent-'+m,at+60);
  run('INSERT INTO core_automation_consents VALUES(?,?,?,1,?,60,?,?,?)',u,w,'schedule-'+m,'consent-'+m,at,at+60,at+600);
  run('INSERT INTO core_automation_occurrences VALUES(?,?,?,1,?,?)',u,w,'schedule-'+m,at+60,auto);
  return {u,c,w,m};
 }
 const a=seed('alice','alice-chat-1',101),b=seed('alice','alice-chat-2',102),c=seed('bob','bob-chat-001',103);
 const tables=['core_workspaces','core_tasks','core_task_journals','core_task_events','core_artifacts','core_artifact_versions','core_research_evidence','core_chat_research','core_studio_reports','core_chat_workspace_memory_settings','core_chat_workspace_memories','core_automation_schedules','core_automation_consents','core_automation_occurrences','core_studio_cleanup_pending'];
 const counts=x=>Object.fromEntries(tables.map(table=>[table,get('SELECT count(*) n FROM '+table+' WHERE user_id=? AND '+(table==='core_workspaces'?'id':'workspace_id')+'=?',x.u,x.w).n]));
 const zero=x=>{for(const [k,n] of Object.entries(counts(x)))assert.equal(n,0,k);assert.equal(get('SELECT count(*) n FROM conversations WHERE user_id=? AND id=?',x.u,x.c).n,0);assert.equal(get('SELECT count(*) n FROM messages WHERE user_id=? AND conversation_id=?',x.u,x.c).n,0);};
 const fk=()=>assert.deepEqual(raw.prepare('PRAGMA foreign_key_check').all(),[]);
 let inject=null;
 const db={prepare(sql){return {bind(...args){return {sql,args}}}},async batch(items){raw.exec('BEGIN');try{const out=items.map(({sql,args},i)=>{inject?.(i);const stmt=raw.prepare(sql);const before=get('SELECT total_changes() n').n;const rows=stmt.columns().length?stmt.all(...args):(stmt.run(...args),[]);return {success:true,results:rows,meta:{changes:get('SELECT total_changes() n').n-before}}});raw.exec('COMMIT');return out}catch(e){raw.exec('ROLLBACK');throw e}}};
 const del=(conversationId=null,sessionHash=hash)=>deleteConversationWithStudioCleanup(db,{userId:'alice',sessionHash,conversationId});
 return {raw,db,run,get,a,b,c,counts,zero,fk,del,inject:f=>{inject=f}};
}
test('single conversation: all derived rows removed, another chat and another owner unchanged',async t=>{const f=fixture(t),b=f.counts(f.b),c=f.counts(f.c);const receipt=await f.del(f.a.c);assert.ok(receipt.meta.changes>1);f.zero(f.a);assert.deepEqual(f.counts(f.b),b);assert.deepEqual(f.counts(f.c),c);f.fk()});
test('bulk deletion: validate actual row state separately from cascade change count',async t=>{const f=fixture(t),c=f.counts(f.c);const receipt=await f.del();assert.ok(receipt.meta.changes>2);t.diagnostic('cascade-inclusive receipt changes='+receipt.meta.changes+'; top-level conversations=2');f.zero(f.a);f.zero(f.b);assert.deepEqual(f.counts(f.c),c);f.fk()});
test('bulk replay idempotent and cannot delete foreign owner',async t=>{const f=fixture(t),c=f.counts(f.c);await f.del();assert.equal((await f.del()).meta.changes,0);assert.equal((await f.del(f.c.c)).meta.changes,0);f.zero(f.a);f.zero(f.b);assert.deepEqual(f.counts(f.c),c);f.fk()});
test('wrong, revoked or expired session leaves exact row counts unchanged',async t=>{const f=fixture(t),before=[f.a,f.b,f.c].map(f.counts);await assert.rejects(f.del(null,otherHash),/malformed JSON/);f.run('UPDATE sessions SET expires_at=0 WHERE user_id=?','alice');await assert.rejects(f.del(),/malformed JSON/);f.run('DELETE FROM sessions WHERE user_id=?','alice');await assert.rejects(f.del(),/malformed JSON/);assert.deepEqual([f.a,f.b,f.c].map(f.counts),before);f.fk()});
test('mid-batch error rolls back conversation, derived data and pending cleanup',async t=>{const f=fixture(t),before=[f.a,f.b,f.c].map(f.counts);f.inject(i=>{if(i===2)throw Error('synthetic fault')});await assert.rejects(f.del(),/synthetic fault/);assert.deepEqual([f.a,f.b,f.c].map(f.counts),before);assert.equal(f.get('SELECT count(*) n FROM conversations').n,3);f.fk()});
test('final fence rejects session revocation in transaction and rolls back all writes',async t=>{const f=fixture(t),before=[f.a,f.b,f.c].map(f.counts);f.inject(i=>{if(i===6)f.run('UPDATE sessions SET expires_at=0 WHERE user_id=?','alice')});await assert.rejects(f.del(),/malformed JSON/);assert.deepEqual([f.a,f.b,f.c].map(f.counts),before);assert.equal(f.get('SELECT count(*) n FROM conversations').n,3);f.fk()});
test('message replacement removes Research and Studio but retains memory and automation',async t=>{const f=fixture(t),b=f.counts(f.b),c=f.counts(f.c),fence=()=>prepareChatSessionWriteFence(f.db,'alice',hash);await f.db.batch([fence(),f.db.prepare('DELETE FROM messages WHERE id=? AND user_id=? AND conversation_id=?').bind(f.a.m,'alice',f.a.c),...prepareStudioCleanup(f.db,'alice',f.a.c),fence()]);const a=f.counts(f.a);for(const k of ['core_studio_reports','core_research_evidence','core_artifacts','core_artifact_versions','core_chat_research','core_studio_cleanup_pending'])assert.equal(a[k],0,k);for(const k of ['core_workspaces','core_chat_workspace_memories','core_chat_workspace_memory_settings','core_automation_schedules','core_automation_consents','core_automation_occurrences','core_tasks'])assert.equal(a[k],1,k);assert.deepEqual(f.counts(f.b),b);assert.deepEqual(f.counts(f.c),c);f.fk()});
test('source evidence deletion and scoped drain retain research task, memory and automation',async t=>{const f=fixture(t),b=f.counts(f.b),c=f.counts(f.c);await f.db.batch([f.db.prepare('DELETE FROM core_research_evidence WHERE user_id=? AND workspace_id=?').bind('alice',f.a.w),...prepareStudioCleanup(f.db,'alice',f.a.c)]);const a=f.counts(f.a);assert.equal(a.core_tasks,3);assert.equal(a.core_studio_reports,0);assert.equal(a.core_artifacts,1);assert.equal(a.core_studio_cleanup_pending,0);assert.equal(a.core_chat_workspace_memories,1);assert.equal(a.core_automation_occurrences,1);assert.deepEqual(f.counts(f.b),b);assert.deepEqual(f.counts(f.c),c);f.fk()});

// A schedule or standalone artifact can exist before its first task. Neither
// may be lost just because the latest Research response is replaced.
async function replaceResearchMessage(f){
 const fence=()=>prepareChatSessionWriteFence(f.db,'alice',hash);
 await f.db.batch([fence(),f.db.prepare('DELETE FROM messages WHERE id=? AND user_id=? AND conversation_id=?').bind(f.a.m,'alice',f.a.c),...prepareStudioCleanup(f.db,'alice',f.a.c),fence()]);
}
function removeMemoryAndOccurrence(f){
 f.run('DELETE FROM core_chat_workspace_memory_settings WHERE user_id=? AND workspace_id=?','alice',f.a.w);
 f.run('DELETE FROM core_tasks WHERE id=?','automation-'+f.a.m);
}
test('replacement without memory, automation or other dependencies removes empty workspace',async t=>{
 const f=fixture(t),b=f.counts(f.b),c=f.counts(f.c);removeMemoryAndOccurrence(f);
 f.run('DELETE FROM core_automation_schedules WHERE user_id=? AND workspace_id=?','alice',f.a.w);
 await replaceResearchMessage(f);
 for(const [name,n] of Object.entries(f.counts(f.a)))assert.equal(n,0,name);
 assert.equal(f.get('SELECT count(*) n FROM conversations WHERE id=?',f.a.c).n,1);
 assert.deepEqual(f.counts(f.b),b);assert.deepEqual(f.counts(f.c),c);f.fk();
});
test('replacement with a not-yet-run schedule and no memory retains schedule and consent',async t=>{
 const f=fixture(t);removeMemoryAndOccurrence(f);
 // Remove the report first and drain it, then reproduce the legacy Research
 // trigger's no-task branch while a scheduled consent still exists.
 await f.db.batch([f.db.prepare('DELETE FROM core_studio_reports WHERE user_id=? AND workspace_id=?').bind('alice',f.a.w),...prepareStudioCleanup(f.db,'alice',f.a.c)]);
 await replaceResearchMessage(f);
 const a=f.counts(f.a);for(const k of ['core_workspaces','core_automation_schedules','core_automation_consents'])assert.equal(a[k],1,k);
 assert.equal(a.core_tasks,0);assert.equal(a.core_studio_cleanup_pending,0);f.fk();
});
test('replacement retains standalone artifact not attached to a task',async t=>{
 const f=fixture(t);removeMemoryAndOccurrence(f);f.run('DELETE FROM core_automation_schedules WHERE user_id=? AND workspace_id=?','alice',f.a.w);
 f.run('INSERT INTO core_artifacts VALUES(?,?,?,?,?,?)','standalone','alice',f.a.w,null,'document',1);
 await replaceResearchMessage(f);
 const a=f.counts(f.a);assert.equal(a.core_workspaces,1);assert.equal(a.core_artifacts,1);assert.equal(a.core_tasks,0);assert.equal(a.core_studio_cleanup_pending,0);f.fk();
});

test('replacement retains consent history even before a schedule exists',async t=>{
 const f=fixture(t);removeMemoryAndOccurrence(f);f.run('DELETE FROM core_automation_schedules WHERE user_id=? AND workspace_id=?','alice',f.a.w);
 const now=f.get('SELECT unixepoch() n').n;
 f.run('INSERT INTO core_automation_consent_proposals VALUES(?,?,?,?,?,?,?)','proposal-preserved','alice',f.a.w,digest,now,now+60,now);
 f.run('INSERT INTO core_automation_consent_receipts VALUES(?,?,?,?,?,?,?)','receipt-preserved','alice',f.a.w,digest,now,now+60,now);
 await replaceResearchMessage(f);
 assert.equal(f.counts(f.a).core_workspaces,1);assert.equal(f.counts(f.a).core_tasks,0);
 assert.equal(f.get('SELECT count(*) n FROM core_automation_consent_proposals WHERE workspace_id=?',f.a.w).n,1);
 assert.equal(f.get('SELECT count(*) n FROM core_automation_consent_receipts WHERE workspace_id=?',f.a.w).n,1);f.fk();
});
