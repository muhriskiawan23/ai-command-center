import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { executeGitHubChatTool, availableGitHubTools } from '../src/plugin-runtime.js';
import { boundedGitHubToolMessage, GITHUB_TOOL_RESULT_MAX_BYTES } from '../src/plugin-result-budget.js';

async function fixture(t,{expired=false}={}) {
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE github_connections(user_id TEXT PRIMARY KEY,github_user_id INTEGER,github_login TEXT,github_avatar_url TEXT,encrypted_access_token TEXT,encrypted_refresh_token TEXT,access_token_expires_at INTEGER,refresh_token_expires_at INTEGER,connected_at INTEGER,updated_at INTEGER)');
  const key=crypto.getRandomValues(new Uint8Array(32));
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const aes=await crypto.subtle.importKey('raw',key,'AES-GCM',false,['encrypt']);
  const token='synthetic-local-fixture-not-a-real-token';
  const enc=await crypto.subtle.encrypt({name:'AES-GCM',iv},aes,new TextEncoder().encode(token));
  const base64=x=>Buffer.from(x).toString('base64url');
  const now=Math.floor(Date.now()/1000);
  db.prepare('INSERT INTO github_connections VALUES (?,?,?,?,?,?,?,?,?,?)').run('owner',1,'demo','',base64(iv)+'.'+base64(enc),null,now+(expired?-100:3600),null,now,now);
  const calls=[];
  let reads=0;
  const originalFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=originalFetch;db.close()});
  globalThis.fetch=async (url,init)=>{
    assert.equal(init.headers.Authorization,'Bearer '+token);
    const u=new URL(url);assert.equal(u.origin,'https://api.github.com');
    calls.push(u.pathname+u.search);
    const route=u.pathname;
    if(route==='/user/installations')return Response.json({installations:[{id:12}]});
    if(route==='/user/installations/12/repositories')return Response.json({repositories:[{full_name:'demo/project',private:true,default_branch:'main'}]});
    if(route==='/repos/demo/project')return Response.json({full_name:'demo/project'});
    if(route==='/repos/demo/project/contents/README.md')return Response.json({type:'file',encoding:'base64',content:Buffer.from('漢字🙂'.repeat(10000)).toString('base64')});
    if(route==='/repos/demo/project/issues')return Response.json([{number:3,title:'Example',state:'open'}]);
    if(route==='/repos/other/project')return Response.json({message:'Not found'},{status:404});
    throw Error('unexpected mock URL: '+url);
  };
  return {db,calls,readCount:()=>reads,env:{BOR_GITHUB_CHAT_TOOLS_ENABLED:'true',GITHUB_TOKEN_ENCRYPTION_KEY:base64(key),DB:{prepare(sql){return {bind(...args){return {async first(){reads++;return db.prepare(sql).get(...args)??null;}}}}}}}};
}

test('real read adapter decrypts local synthetic account and returns repositories, issues and bounded file',async t=>{
  const {env,calls}=await fixture(t);const user={id:'owner'};
  assert.equal((await availableGitHubTools('cek repositori saya',user,env)).length,3);
  const repos=await executeGitHubChatTool(user,env,'list_github_repositories',{});assert.equal(repos.repositories[0].fullName,'demo/project');
  const issues=await executeGitHubChatTool(user,env,'list_github_issues',{repository:'demo/project'});assert.equal(issues.issues[0].number,3);
  const file=await executeGitHubChatTool(user,env,'read_github_file',{repository:'demo/project',path:'README.md'});assert.ok(file.content.startsWith('漢字🙂'));assert.equal(file.truncated,true);
  const msg=boundedGitHubToolMessage({id:'local',name:'read_github_file'},file);assert.ok(Buffer.byteLength(JSON.stringify(msg))<=GITHUB_TOOL_RESULT_MAX_BYTES);assert.equal(JSON.parse(msg.content).result.truncated,true);
  assert.equal(calls.length,6);
});
test('different user or disconnected account cannot read from owner connection',async t=>{
  const {env,db,calls}=await fixture(t);assert.deepEqual(await availableGitHubTools('GitHub repos',{id:'other'},env),[]);
  assert.match((await executeGitHubChatTool({id:'other'},env,'list_github_repositories',{})).error,/connection is unavailable/);
  db.prepare('DELETE FROM github_connections WHERE user_id=?').run('owner');
  assert.match((await executeGitHubChatTool({id:'owner'},env,'list_github_repositories',{})).error,/connection is unavailable/);
  assert.equal(calls.length,0);
});
test('expired access without refresh token fails closed before network',async t=>{
  const {env,calls}=await fixture(t,{expired:true});assert.match((await executeGitHubChatTool({id:'owner'},env,'list_github_repositories',{})).error,/expired/);assert.equal(calls.length,0);
});
test('malformed arguments and sensitive filenames never reach provider',async t=>{
  const {env,calls,readCount}=await fixture(t);const user={id:'owner'};
  assert.match((await executeGitHubChatTool(user,env,'read_github_file',{repository:'demo/project',path:'../README.md'})).error,/invalid arguments/);assert.equal(readCount(),0);
  assert.match((await executeGitHubChatTool(user,env,'read_github_file',{repository:'demo/project',path:'.env'})).error,/valid file path/);assert.equal(calls.length,0);
});
test('provider denies inaccessible repository before content request',async t=>{
  const {env,calls}=await fixture(t);const result=await executeGitHubChatTool({id:'owner'},env,'read_github_file',{repository:'other/project',path:'README.md'});assert.ok(result.error);assert.deepEqual(calls,['/repos/other/project']);
});
