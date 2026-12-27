import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { parseTaskCommand, executeTaskChat, recentTaskId } from '../src/tasks/chat.js';

function fixture(){
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE users(id TEXT PRIMARY KEY);
    INSERT INTO users VALUES('a'),('b');
    CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id TEXT,expires_at INTEGER);
    CREATE TABLE messages(id INTEGER PRIMARY KEY,user_id TEXT,conversation_id TEXT,role TEXT,idempotency_key TEXT);
    INSERT INTO sessions VALUES('${'a'.repeat(64)}','a',unixepoch()+3600),('${'b'.repeat(64)}','b',unixepoch()+3600);`);
  for(const migration of ['0042_user_tasks.sql','0044_task_chat_requests.sql','0045_user_task_cancellation.sql'])sqlite.exec(readFileSync(new URL('../migrations/'+migration,import.meta.url),'utf8'));
  const stmt=(sql,args=[])=>({bind:(...v)=>stmt(sql,v),first:async()=>sqlite.prepare(sql).get(...args)??null,
    all:async()=>({success:true,results:sqlite.prepare(sql).all(...args)}),
    perform:()=>{const s=sqlite.prepare(sql);return s.columns().length?{success:true,results:s.all(...args)}:{success:true,meta:{changes:Number(s.run(...args).changes)}}}});
  const db={prepare:sql=>stmt(sql),batch:async statements=>{
    sqlite.exec('BEGIN');
    try{const out=statements.map(s=>s.perform());sqlite.exec('COMMIT');return out;}
    catch(error){sqlite.exec('ROLLBACK');throw error;}
  }};
  const get=(id='a')=>sqlite.prepare('SELECT * FROM user_tasks WHERE user_id=? ORDER BY title').all(id);
  let calls=0;
  const run=(message,opts={})=>executeTaskChat({db,owner:'a',sessionHash:'a'.repeat(64),requestId:crypto.randomUUID(),
    message,command:parseTaskCommand(message),sessionActive:async()=>true,
    generate:async()=>{calls++;return {ok:true,result:'Hasil tugas yang nyata.'};},...opts});
  return {sqlite,db,get,run,calls:()=>calls};
}
test('parser handles explicit and natural commands but not quotes, questions or arbitrary instructions',()=>{
  for(const [str,action] of [['buat tugas: Promosi','create'],['Buatkan tugas untuk menyusun promosi','create'],['daftar tugas','list'],['kerjakan tugas Promosi','run'],['revisi tugas: Promosi | singkat','revise'],['revisi hasilnya agar profesional','revise'],['revisi tugas Promosi supaya lebih profesional','revise'],['selesaikan tugas: Promosi','approve'],['batalkan tugas: Promosi','cancel'],['please create a task for launch','create'],['revise the task: Launch | shorter','revise']]){
    assert.equal(parseTaskCommand(str)?.action,action,str);
  }
  for(const str of ['Apa itu Tasks?','Jangan buat tugas: X','"buat tugas: X"','Terjemahkan buat tugas: X','Halo\nbuat tugas: X','Apa isi catatan.txt?','revisi teks ini','tolong buatkan tugas apa itu','selesaikan soal ini'])assert.equal(parseTaskCommand(str),null,str);
});
test('create, list, run, revise and approve; replay does not spend or duplicate',async()=>{
  const f=fixture(),requestId=crypto.randomUUID();
  try{
    assert.match((await f.run('buat tugas: Promosi',{requestId})).response,/Belum dikerjakan/);
    assert.equal((await f.run('buat tugas: Promosi',{requestId})).replayed,true);
    assert.equal((await f.run('buat tugas: Lain',{requestId})).conflict,true);
    assert.equal(f.get().length,1);
    assert.match((await f.run('daftar tugas')).response,/Promosi/);
    assert.equal(f.calls(),0);
    const runId=crypto.randomUUID();
    assert.match((await f.run('kerjakan tugas Promosi',{requestId:runId})).response,/Perlu dicek/);
    assert.equal((await f.run('kerjakan tugas Promosi',{requestId:runId})).replayed,true);
    assert.equal(f.calls(),1);
    assert.equal(f.get()[0].status,'review');
    const revised=await f.run('revisi tugas: Promosi | lebih singkat',{generate:async t=>{
      assert.equal(t.note,'lebih singkat');assert.equal(t.previousResult,'Hasil tugas yang nyata.');return {ok:true,result:'Versi baru.'};
    }});
    assert.match(revised.response,/Versi baru/);
    assert.match((await f.run('selesaikan tugas: Promosi')).response,/Selesai/);
    assert.equal(f.get()[0].status,'done');assert.equal(f.get()[0].result,'Versi baru.');
  }finally{f.sqlite.close();}
});
test('owner isolation, duplicate titles and safe partial names',async()=>{
  const f=fixture();
  try{
    await f.run('buat tugas: Sama');await f.run('buat tugas: Sama');
    const b={owner:'b',sessionHash:'b'.repeat(64)};
    assert.match((await f.run('daftar tugas',b)).response,/Belum ada/);
    assert.match((await f.run('kerjakan tugas Sama',b)).response,/tidak ditemukan/);
    assert.match((await f.run('kerjakan tugas Sama')).response,/beberapa tugas/);
    assert.match((await f.run('kerjakan tugas Sam')).response,/judul lengkap/);
    assert.equal(f.calls(),0);
    assert.match((await f.run('kerjakan tugas: '+f.get()[0].id)).response,/Perlu dicek/);
  }finally{f.sqlite.close();}
});
test('deictic references are bound to the latest saved task command in the same conversation',async()=>{
  const f=fixture(),requestId=crypto.randomUUID();
  try{
    await f.run('buat tugas: Promosi',{requestId,conversationId:'c'});
    assert.equal(await recentTaskId(f.db,'a','c'),null);
    f.sqlite.prepare('INSERT INTO messages(user_id,conversation_id,role,idempotency_key) VALUES(?,?,?,?)').run('a','c','user',requestId);
    assert.equal(await recentTaskId(f.db,'a','c'),f.get()[0].id);
    assert.equal(await recentTaskId(f.db,'a','other'),null);
    assert.match((await f.run('kerjakan tugas Promosi tadi',{conversationId:'c'})).response,/Perlu dicek/);
    f.sqlite.prepare('INSERT INTO messages(user_id,conversation_id,role,idempotency_key) VALUES(?,?,?,?)').run('a','c','user','ordinary-chat');
    assert.equal(await recentTaskId(f.db,'a','c'),null);
  }finally{f.sqlite.close();}
});
test('parallel retry, cancellation, and late generation never overwrite a newer state',async()=>{
  const f=fixture(),requestId=crypto.randomUUID();
  try{
    await f.run('buat tugas: Lambat');
    let release,started;
    const entered=new Promise(r=>{started=r;});
    const first=f.run('kerjakan tugas: Lambat',{requestId,generate:async()=>{started();await new Promise(r=>{release=r;});return {ok:true,result:'TERLAMBAT'};}});
    await entered;
    assert.equal((await f.run('kerjakan tugas: Lambat',{requestId})).pending,true);
    assert.match((await f.run('batalkan tugas Lambat')).response,/Dibatalkan/);
    assert.match((await f.run('kerjakan tugas Lambat')).response,/Dibatalkan/);
    release();
    assert.doesNotMatch((await first).response,/TERLAMBAT/);
    assert.equal(f.get()[0].result,null);
    assert.ok(f.get()[0].cancelled_at);
    assert.match((await f.run('daftar tugas')).response,/Dibatalkan/);
  }finally{f.sqlite.close();}
});
test('failed inference never claims review; session revocation fences late results',async()=>{
  const f=fixture();
  try{
    await f.run('buat tugas: Error');
    const failure=await f.run('kerjakan tugas Error',{generate:async()=>({ok:false,message:'no budget'})});
    assert.match(failure.response,/Gagal/);assert.equal(f.get()[0].result,null);
    await assert.rejects(f.run('kerjakan tugas Error',{generate:async()=>{
      f.sqlite.prepare('DELETE FROM sessions WHERE user_id=?').run('a');return {ok:true,result:'PRIVATE'};
    }}));
    assert.equal(f.get()[0].status,'running');assert.equal(f.get()[0].result,null);
    f.sqlite.prepare('DELETE FROM users WHERE id=?').run('a');
    assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM task_chat_requests').get().n,0);
  }finally{f.sqlite.close();}
});

test('cancel pending and review without losing history or spending inference',async()=>{
  const f=fixture();
  try{
    await f.run('buat tugas: Pending');
    const req=crypto.randomUUID();
    assert.match((await f.run('batalkan tugas Pending',{requestId:req})).response,/Dibatalkan/);
    assert.equal((await f.run('batalkan tugas Pending',{requestId:req})).replayed,true);
    assert.match((await f.run('kerjakan tugas Pending')).response,/Dibatalkan/);
    assert.equal(f.calls(),0);
    await f.run('buat tugas: Review');
    await f.run('kerjakan tugas Review');
    assert.match((await f.run('batalkan tugas Review')).response,/Dibatalkan/);
    assert.match((await f.run('selesaikan tugas Review')).response,/Dibatalkan/);
    assert.match((await f.run('revisi tugas Review | singkat')).response,/Dibatalkan/);
    assert.equal(f.calls(),1);
    assert.equal(f.get().length,2);
    assert.equal(f.get().find(t=>t.title==='Review').result,'Hasil tugas yang nyata.');
    assert.ok(f.get().every(t=>t.cancelled_at));
    assert.match((await f.run('list tasks')).response,/Cancelled/);
  }finally{f.sqlite.close();}
});
