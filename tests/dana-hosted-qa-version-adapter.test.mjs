import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {baseline} from '../scripts/dana-hosted-qa-lifecycle.mjs';
import {makeVersionAdapter,buildExpiringQaSource} from '../scripts/dana-hosted-qa-version-adapter.mjs';
const source=readFileSync(new URL('../src/dana-sandbox-worker.js',import.meta.url),'utf8');
const temp='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const other='11111111-2222-4333-8444-555555555555';
const binding={name:'DANA_SANDBOX_DB',type:'d1',id:baseline.database};
const secret={name:baseline.secret,type:'secret_text'};
function fixture({badScope=false,ambiguous=false,loggingNull=false,concurrent=false}={}){
 let active=baseline.version,tag,uploaded=false;
 const writes=[];
 const fetcher=async(url,init)=>{
  assert.equal(new URL(url).hostname,'api.cloudflare.com');
  const path=new URL(url).pathname.split('/workers/scripts/bor-ai-dana-sandbox')[1];
  assert.equal(init.redirect,'error');
  if(init.method==='GET'){
   if(path==='/settings')return ok({bindings:active===temp?[binding,secret]:[binding]});
   if(path==='/script-settings')return ok({observability:loggingNull?null:{enabled:false,logs:{enabled:false,invocation_logs:false},traces:{enabled:false},redact_query_string:true},logpush:false,tail_consumers:null});
   if(path==='/deployments')return ok({deployments:[{versions:[{version_id:active,percentage:100}]}]});
   if(path==='/secrets')return ok(active===temp?[secret]:[]);
   if(path==='/subdomain')return ok({enabled:true,previews_enabled:false});
   if(path==='/versions/'+baseline.version)return ok({id:baseline.version,resources:{bindings:[binding],script:{etag:'68aa332b661dda84db487a4ca1aae9fe6956d5c6df3c76c0d1fc7651b964b2a4'},script_runtime:{compatibility_date:'2026-11-25',usage_model:'standard'}}});
   if(path==='/versions/'+temp&&uploaded)return ok({id:temp,annotations:{'workers/tag':tag},resources:{bindings:badScope?[binding,secret,{name:'unexpected'}]:[binding,secret],script_runtime:{compatibility_date:'2026-11-25',usage_model:'standard'}}});
   throw Error('Unexpected fixture read');
  }
  writes.push(path);
  if(path==='/versions'){
   const m=JSON.parse(await init.body.get('metadata').text());
   assert.equal(m.bindings.length,2);assert.equal(m.bindings[0].database_id,baseline.database);
   assert.equal(m.bindings[1].name,baseline.secret);
   assert.match(m.bindings[1].text,/^[a-f0-9]{64}$/);
   tag=m.annotations['workers/tag'];uploaded=true;
   assert.match(await init.body.get('worker.js').text(),/if\(Date\.now\(\)>=\d+\)return false/);
   if(concurrent)active=other;
   return ok({id:temp});
  }
  if(path==='/deployments'){
   const b=JSON.parse(init.body);assert.equal(b.versions.length,1);assert.equal(b.versions[0].percentage,100);
   active=b.versions[0].version_id;
   if(ambiguous&&active===temp)throw Error('Simulated ambiguous response');
   return ok({id:'fixture'});
  }
  throw Error('Unexpected mutation');
 };
 const ok=result=>Response.json({success:true,result});
 const adapter=makeVersionAdapter({accountId:'a'.repeat(32),apiToken:'fixture-token',source,authorized:true,fetcher});
 return {adapter,writes,getActive:()=>active};
}
const install=a=>a.installDigest({name:baseline.secret,digest:'a'.repeat(64)});
test('upload candidate then restore exact baseline',async()=>{const f=fixture();await install(f.adapter);assert.equal(await f.adapter.confirmScopedDigest(),true);assert.equal(f.getActive(),temp);await f.adapter.restoreBaseline();assert.equal(f.getActive(),baseline.version);assert.deepEqual(f.writes,['/versions','/deployments','/deployments']);});
test('unverified logging prevents every mutation',async()=>{const f=fixture({loggingNull:true});await assert.rejects(install(f.adapter),/logging gate/);assert.deepEqual(f.writes,[]);});
test('wrong candidate bindings prevent traffic switch',async()=>{const f=fixture({badScope:true});await assert.rejects(install(f.adapter),/Candidate scope/);await f.adapter.restoreBaseline();assert.deepEqual(f.writes,['/versions']);});
test('ambiguous deployment can restore known candidate',async()=>{const f=fixture({ambiguous:true});await assert.rejects(install(f.adapter),/ambiguous/);await f.adapter.restoreBaseline();assert.equal(f.getActive(),baseline.version);});
test('concurrent deployment is never overwritten',async()=>{const f=fixture({concurrent:true});await assert.rejects(install(f.adapter),/Concurrent/);await assert.rejects(f.adapter.restoreBaseline(),/Concurrent/);assert.equal(f.getActive(),other);assert.deepEqual(f.writes,['/versions']);});
test('explicit authorization and pinned source required',()=>{assert.throws(()=>makeVersionAdapter({}),/authorization/);assert.throws(()=>buildExpiringQaSource(source+'\n',Date.now()+10000),/Unverified/);assert.throws(()=>buildExpiringQaSource(source,Date.now()+600000),/expiration/);});
test('expired candidate rejects even correct bearer',async()=>{const expiry=Date.now()+10000;const code=buildExpiringQaSource(source,expiry);const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));const oldNow=Date.now;try{Date.now=()=>expiry;const token='a'.repeat(64);const {createHash}=await import('node:crypto');const r=await worker.fetch(new Request('https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev/internal/d1-readiness',{headers:{authorization:'Bearer '+token}}),{DANA_SANDBOX_QA_TOKEN_SHA256:createHash('sha256').update(token).digest('hex'),DANA_SANDBOX_DB:{prepare(){throw Error('must not read')}}});assert.equal(r.status,404);}finally{Date.now=oldNow;}});
