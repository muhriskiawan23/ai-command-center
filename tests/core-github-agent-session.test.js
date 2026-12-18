import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import worker from '../src/index.js';
import {listGitHubDirectoryForChat} from '../src/github-oauth.js';
import {createD1,seedSession} from './e2e/harness.js';
const origin='https://bor.example',owner='github-agent-owner',marker='Synthetic private repository documentation.';
const hash=x=>createHash('sha256').update(x).digest('hex');
async function fixture(t,phase,directory=null){
 const DB=createD1();t.after(()=>DB.sqlite.close());
 const token=seedSession(DB,{id:owner,email:'owner@example.invalid',sessionBytes:32});
 const now=Math.floor(Date.now()/1000),replacement=randomBytes(32).toString('base64url');
 DB.sqlite.prepare('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)').run(hash(replacement),owner,now+3600,now);
 const key=await crypto.subtle.importKey('raw',new Uint8Array(32),'AES-GCM',false,['encrypt']);
 const iv=new Uint8Array(12),cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,new TextEncoder().encode('synthetic-token'));
 const encrypted=Buffer.from(iv).toString('base64url')+'.'+Buffer.from(cipher).toString('base64url');
 DB.sqlite.prepare('INSERT INTO github_connections(user_id,github_user_id,github_login,encrypted_access_token,access_token_expires_at,connected_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(owner,101,'fixture',encrypted,now+(phase==='expiry'?30:600),now,now);
 let revocations=0,toolRequests=0,followups=0;
 const revoke=()=>{assert.equal(Number(DB.sqlite.prepare('DELETE FROM sessions WHERE token_hash=? AND user_id=?').run(hash(token),owner).changes),1);revocations++;};
 const network=[];
 const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch});
 globalThis.fetch=async (url,init)=>{
  const u=new URL(url);assert.equal(u.origin,'https://api.github.com');
  assert.equal(init.method,'GET');assert.equal(init.redirect,'error');
  assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-token');network.push(u.pathname);
  if(u.pathname==='/repos/fixture/repo'){
   if(phase==='metadata')revoke();
   return Response.json({id:42,full_name:'fixture/repo'});
  }
  if(directory!==null&&u.pathname==='/repos/fixture/repo/contents'+(directory==='.'?'':'/'+directory)){
   if(phase==='content')revoke();
   if(phase==='oversize')return new Response('x'.repeat(1000001));
   const parent=directory==='.'?'':directory+'/';
   return Response.json([
    {type:'file',name:'README.md',path:parent+'README.md',content:'never return raw payload'},
    {type:'dir',name:'src',path:parent+'src'},
    {type:'file',name:'.env',path:parent+'.env'},
    {type:'file',name:'other',path:'outside/other'},
    {type:'symlink',name:'link',path:parent+'link',target:'README.md'},
    {type:'file',name:'sub',path:parent+'sub',submodule_git_url:'https://example.invalid'},
    ...Array.from({length:phase==='many'?100:0},(_,i)=>({type:'file',name:'file'+i,path:parent+'file'+i}))
   ]);
  }
  if(u.pathname==='/repos/fixture/repo/contents/README.md'){
   if(phase==='content')revoke();
   return Response.json({type:'file',encoding:'base64',content:Buffer.from(marker).toString('base64')});
  }
  throw Error('unexpected provider call');
 };
 const env={DB,BOR_GITHUB_CHAT_TOOLS_ENABLED:'true',BOR_PLUGIN_TOOL_DAILY_USD_LIMIT:'0.10',
  GITHUB_TOKEN_ENCRYPTION_KEY:'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  BOR_WEB_SEARCH_MODE:'off',URL_READER_ENABLED:'false',USAGE_SALT:'synthetic-fixture',
  CHAT_LIMITER:{limit:async()=>({success:true})},
  AI:{async run(_model,payload){
   if(payload.messages.some(m=>m.role==='tool')){
    followups++;
    if(directory!==null){
     const context=JSON.stringify(payload.messages.filter(m=>m.role==='tool'));
     assert.match(context,/README\.md/);
     assert.match(context,/"?src/);
     assert.doesNotMatch(context,/never return raw payload|\.env|outside\/other|submodule_git_url|synthetic-token/);
     if(phase==='followup')revoke();
     return {response:'The repository directory contains README.md and src. These are immediate entries obtained using the bounded read-only GitHub connector. No files were changed and no pull request was created.\nThe directory listing contains only immediate paths; additional file contents would require a separate authorized read.'};
    }
    if(phase==='expiry')assert.doesNotMatch(JSON.stringify(payload.messages),/Synthetic private repository documentation/);
    else assert.ok(JSON.stringify(payload.messages).includes(marker));
    if(phase==='followup')revoke();
    return {response:phase==='expiry'?'The connection requires reconnection before reading the file. No repository content was retrieved from the provider.\nReconnect the existing account and repeat the request only after authentication has been restored.':'README.md contains the following bounded source information: '+marker+'\nThe available file was retrieved using read-only repository permissions, without modifying any repository content or creating a pull request.'};
   }
   if(payload.tools?.length){
    toolRequests++;
    if(phase==='model')revoke();
    if(directory!==null){
     assert.ok(payload.tools.some(tool=>(tool.name??tool.function?.name)==='list_github_directory'));
     return {tool_calls:[{id:'fixture-tool',name:'list_github_directory',arguments:{repository:'fixture/repo',directory}}]};
    }
    return {tool_calls:[{id:'fixture-tool',name:'read_github_file',arguments:{repository:'fixture/repo',path:'README.md'}}]};
   }
   return {response:'A deterministic synthetic response with no tool request.'};
  }}
 };
 const call=()=>worker.fetch(new Request(origin+'/api/chat',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:'__Host-borai_session='+token},body:JSON.stringify({message:directory===null?'Read my GitHub repository README.md':'Browse the root directory of my GitHub repository',language:'en',agent:'coder'})}),env);
 return {DB,call,network,counts:()=>({revocations,toolRequests,followups}),readDirectory:(path=directory)=>listGitHubDirectoryForChat({id:owner},{...env,BOR_GITHUB_SESSION_CHECK:async()=>Boolean(DB.sqlite.prepare('SELECT 1 FROM sessions WHERE token_hash=? AND user_id=?').get(hash(token),owner))},'fixture/repo',path)};
}
for(const [phase,expected] of [['model',0],['metadata',1],['content',2],['followup',2]]){
 test('actual GitHub chat agent stops on session revocation: '+phase,async t=>{
  const f=await fixture(t,phase),r=await f.call();
  assert.equal(r.status,401);assert.doesNotMatch(await r.text(),/Synthetic private repository documentation|synthetic-token/);
  assert.deepEqual(f.counts(),{revocations:1,toolRequests:1,followups:phase==='followup'?1:0});
  assert.equal(f.network.length,expected);
  assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM messages').get().n,0);
  assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id=?').get(owner).n,1);
 });
}
test('authorized GitHub agent uses actual connector GETs, bounded tool context and saved answer',async t=>{
 const f=await fixture(t,'stable'),r=await f.call();const body=await r.json();
 assert.equal(r.status,200,JSON.stringify(body));assert.equal(body.saved,true);
 assert.ok(body.response.includes(marker));assert.deepEqual(f.counts(),{revocations:0,toolRequests:1,followups:1});
 assert.deepEqual(f.network,['/repos/fixture/repo','/repos/fixture/repo/contents/README.md']);
 assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM messages').get().n,2);
});
test('expiring connection does not perform implicit token refresh or repository request',async t=>{
 const f=await fixture(t,'expiry'),r=await f.call();assert.equal(r.status,200);
 assert.equal(f.network.length,0);assert.deepEqual(f.counts(),{revocations:0,toolRequests:1,followups:1});
 assert.doesNotMatch(await r.text(),/synthetic-token|Synthetic private repository documentation/);
});

test('read-only repository directory returns only immediate safe paths and no raw content',async t=>{
 const f=await fixture(t,'stable','.');const r=await f.readDirectory();
 assert.deepEqual(r,{repository:'fixture/repo',directory:'.',entries:[{path:'README.md',type:'file'},{path:'src',type:'dir'}],truncated:false});
 assert.deepEqual(f.network,['/repos/fixture/repo','/repos/fixture/repo/contents']);
 for(const path of ['../outside','/root','.env','src/../x'])assert.match((await f.readDirectory(path)).error,/valid repository directory/);
 assert.equal(f.network.length,2);
});
test('nested directory listings are bounded and report truncation',async t=>{
 const f=await fixture(t,'many','src');const r=await f.readDirectory();assert.equal(r.entries.length,80);assert.equal(r.truncated,true);assert.ok(r.entries.every(x=>x.path.startsWith('src/')));
});
test('directory listing fails closed after session revocation and on oversized provider response',async t=>{
 const f=await fixture(t,'content','.');assert.match((await f.readDirectory()).error,/no longer authorized/);assert.equal(f.network.length,2);
});
test('oversized directory response cannot reach chat context',async t=>{
 const f=await fixture(t,'oversize','.');assert.match((await f.readDirectory()).error,/read safely/);assert.equal(f.network.length,2);
});

test('actual chat router offers directory tool, returns bounded context and persists answer',async t=>{
 const f=await fixture(t,'stable','.');const r=await f.call(),body=await r.json();
 assert.equal(r.status,200,JSON.stringify(body));assert.equal(body.saved,true);assert.match(body.response,/README\.md and src/);
 assert.deepEqual(f.network,['/repos/fixture/repo','/repos/fixture/repo/contents']);
 assert.deepEqual(f.counts(),{revocations:0,toolRequests:1,followups:1});
 assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM messages').get().n,2);
});
for(const [phase,expected] of [['model',0],['metadata',1],['content',2],['followup',2]]){
 test('directory tool through chat rejects replaced owner session at '+phase,async t=>{
  const f=await fixture(t,phase,'.'),r=await f.call();
  assert.equal(r.status,401);assert.doesNotMatch(await r.text(),/README\.md|synthetic-token|never return raw payload/);
  assert.equal(f.network.length,expected);
  assert.deepEqual(f.counts(),{revocations:1,toolRequests:1,followups:phase==='followup'?1:0});
  assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) n FROM messages').get().n,0);
 });
}
