// Native local rehearsal, preserve legacy rows across candidate DDL and restart.
// Never deploy, never use cloud credentials or a remote D1 binding.
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {setTimeout as sleep} from 'node:timers/promises';
import {createHash} from 'node:crypto';
const wrangler=process.env.BOR_LOCAL_WRANGLER;assert.ok(wrangler?.startsWith('/'),'absolute pinned Wrangler required');
const root=mkdtempSync(join(tmpdir(),'bor-native-workspace-memory-')),persist=join(root,'state'),configPath=join(root,'wrangler.json'),dbName='bor-native-workspace-memory-synthetic';
const config={name:dbName,main:fileURLToPath(new URL('./workspace-memory-native-worker.mjs',import.meta.url)),compatibility_date:'2026-10-28',compatibility_flags:['enable_request_signal'],workers_dev:false,preview_urls:false,d1_databases:[{binding:'DB',database_name:dbName,database_id:'00000000-0000-4000-8000-000000000096'}]};
const env={PATH:process.env.PATH,HOME:root,TMPDIR:root,CI:'true',WRANGLER_SEND_METRICS:'false',CLOUDFLARE_API_TOKEN:'',CLOUDFLARE_ACCOUNT_ID:''};
const token='a'.repeat(43),foreign='b'.repeat(43),hash=x=>createHash('sha256').update(x).digest('hex');
const cases=[];
const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
let child,logs='';
async function stop(){
 if(!child)return;const p=child;child=null;if(p.exitCode!==null)return;
 const done=new Promise(resolve=>p.once('exit',resolve));
 try{process.kill(-p.pid,'SIGTERM')}catch{}await Promise.race([done,sleep(2500)]);
 try{process.kill(-p.pid,'SIGKILL')}catch{}await Promise.race([done,sleep(1000)]);
}
async function start(){
 const socket=createServer();await new Promise((resolve,reject)=>{socket.once('error',reject);socket.listen(0,'127.0.0.1',resolve)});
 const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));const base='http://127.0.0.1:'+port;
 child=spawn(wrangler,['dev','--local','--config',configPath,'--persist-to',persist,'--ip','127.0.0.1','--port',String(port)],{env,detached:true,stdio:['ignore','pipe','pipe']});
 for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{logs=(logs+chunk.toString()).slice(-16000)});
 for(let i=0;i<100;i++){if(child.exitCode!==null)break;try{const r=await fetch(base+'/health',{signal:AbortSignal.timeout(2000)});if(r.ok&&(await r.json()).localFixture===true)return base;}catch{}await sleep(300);}
 throw Error('native workspace worker did not start');
}
function apply(name,sql){
 const p=join(root,name+'.sql');writeFileSync(p,sql);
 const r=spawnSync(wrangler,['d1','execute',dbName,'--local','--config',configPath,'--persist-to',persist,'--file',p,'--yes'],{env,encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024});
 assert.equal(r.status,0,'local D1 migration failed: '+String(r.stderr).slice(-3500));
}
async function request(base,path,{body,method=body?'POST':'GET',cookie=token,status=200}={}){
 const r=await fetch(base+path,{method,headers:{Cookie:'__Host-borai_session='+cookie,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(30000)});
 const d=await r.json();assert.equal(r.status,status,JSON.stringify(d));return d;
}
const memory=(base,body,options={})=>request(base,'/api/core/workspace/memory?conversationId=legacy-conversation',{body,...options});
try{
 writeFileSync(configPath,JSON.stringify(config));
 const migrations=readdirSync(new URL('../../migrations/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort();
 apply('baseline',migrations.map(x=>read('migrations/'+x)).concat(['core-workspace-schema.sql','core-task-journal.sql','core-artifact-handoff.sql','core-research-evidence.sql','core-chat-research.sql'].map(x=>read('evaluation/'+x))).join('\n'));
 apply('seed',`INSERT INTO users(id,email,created_at,updated_at) VALUES ('owner','owner@example.invalid',unixepoch(),unixepoch()),('other','other@example.invalid',unixepoch(),unixepoch());
 INSERT INTO sessions VALUES ('${hash(token)}','owner',unixepoch()+3600,unixepoch()),('${hash(foreign)}','other',unixepoch()+3600,unixepoch());
 INSERT INTO conversations(id,user_id,title,created_at,updated_at) VALUES ('legacy-conversation','owner','Preserve this legacy chat',unixepoch(),unixepoch()),('other-conversation','other','Other private chat',unixepoch(),unixepoch());
 INSERT INTO messages(conversation_id,user_id,role,content,created_at) VALUES ('legacy-conversation','owner','user','Synthetic legacy message',unixepoch());
 INSERT INTO user_settings(user_id,memory_enabled,updated_at) VALUES ('owner',1,unixepoch());
 INSERT INTO user_memories(id,user_id,content,created_at,updated_at) VALUES ('legacy-memory','owner','Synthetic personal preference',unixepoch(),unixepoch());`);
 let base=await start();const before=await request(base,'/counts');assert.deepEqual(before.foreign,[]);await stop();
 apply('candidate',read('staging/core-chat-workspace-memory.sql'));
 base=await start();const after=await request(base,'/counts');assert.deepEqual(after,before);cases.push('additive DDL preserves populated baseline');
 assert.equal((await memory(base)).enabled,false);assert.equal((await memory(base,{action:'enable'})).enabled,true);cases.push('explicit opt-in provisions saved chat workspace');
 const items=[{content:'Native workspace preference alpha'},{content:'Native workspace preference beta'}];
 assert.equal((await memory(base,{action:'restore',items})).items.length,2);
 await memory(base,{action:'restore',items:[{content:'Another item'},items[0]]},{status:409});assert.equal((await memory(base)).items.length,2);
 await memory(base,undefined,{cookie:foreign,status:404});cases.push('atomic restore and owner isolation');
 await stop();base=await start();
 assert.equal((await memory(base)).items.length,2);cases.push('persisted memory survives Workerd restart');
 assert.equal((await memory(base,{action:'disable'})).enabled,false);assert.equal((await memory(base)).items.length,2);
 await memory(base,{action:'restore',items:[{content:'Another preference'}]},{status:409});cases.push('consent disable rejects import without erasure');
 await memory(base,{action:'enable'});
 const chat=await request(base,'/api/chat',{body:{message:'Summarize the project briefly.',conversationId:'legacy-conversation',language:'en'}});
 assert.match(chat.response,/synthetic workspace memory was present/i);cases.push('actual chat model context on native D1');
 await request(base,'/api/conversations/legacy-conversation',{method:'DELETE'});
 await memory(base,undefined,{status:404});
 const final=await request(base,'/counts');assert.deepEqual(final.foreign,[]);assert.equal(final.baseline.core_workspaces[0].n,0);assert.equal(final.baseline.conversations[0].n,1);assert.equal(final.baseline.user_memories[0].n,1);cases.push('chat cascade preserves unrelated chat and personal memory');
 console.log(JSON.stringify({runtime:'native local Workerd + D1',pass:cases.length,cases,providerBindings:0,remoteDatabase:false},null,2));
}catch(e){console.error(logs.slice(-5000));throw e}finally{await stop();rmSync(root,{recursive:true,force:true});}
