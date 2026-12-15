import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {collectLedgerEvidence,createReadOnlyRequester,safeDiagnostic,verifyModernV759Evidence} from '../scripts/v758-ledger-live-preflight.mjs';
const fixture=JSON.parse(readFileSync(new URL('./fixtures/commercial-ledger-d1-snapshot-20261215.json',import.meta.url),'utf8'));
const account='a'.repeat(32),root='/accounts/'+account;
const ledger='802872fb-25a6-4275-a9c7-08c1a2a744e2';
const staging='bor-ai-commercial-billing-private-staging',active='825814e7-13e1-48be-b56b-51535772a43d';
const zone='b'.repeat(32);
function mock({dirty=false,bound=false,preview=false,truncated=false,drift=false,d1Incomplete=false,domainsIncomplete=false,activeDrift=false,missingTraffic=false,postBinding=false}={}){
 const seen=[];
 const ok=result=>({success:true,result});
 const page=result=>({...ok(result),result_info:{page:1,total_count:result.length,total_pages:1}});
 const workerNames=[staging,'ai-command-center',...Array.from({length:25},(_,i)=>'test-worker-'+i)];
 if(postBinding)workerNames.push('bor-social-agent');
 const prefix=root+'/workers/scripts/'+staging;
 const request=async(method,path,body)=>{
  seen.push({method,path,sql:body?.sql});
  if(method==='POST'){
   assert.equal(path,root+'/d1/database/'+ledger+'/query');
   const sql=body.sql;
   assert.ok(sql.startsWith('SELECT ')&&!sql.includes(';'));
   let result;
   if(sql.startsWith('SELECT type,name,sql')){
    const offset=Number(sql.match(/OFFSET (\d+)$/)[1]);
    result=fixture.schema.slice(offset,offset+8);
   }else if(sql.startsWith('SELECT count(*) AS n FROM sqlite_schema')){
    result=[{n:127}];
   }else if(sql==='SELECT id,service,schema_version FROM bor_commercial_identity'){
    result=fixture.identity;
   }else{
    const names=[...sql.matchAll(/ AS ([a-z_0-9]+)/g)].map(x=>x[1]);
    assert.ok(names.length>0);
    result=[Object.fromEntries(names.map(n=>[n,dirty&&n==='dana_review_grant'?1:fixture.counts[n]]))];
   }
   return ok([{success:true,results:result}]);
  }
  assert.equal(method,'GET');
  if(path===root+'/d1/database?per_page=100')return {...ok([{uuid:ledger,name:'bor-ai-commercial-billing-staging'},...Array.from({length:9},(_,i)=>({uuid:'mock-'+i}))]),result_info:{page:1,count:10,per_page:100,total_count:d1Incomplete?11:10}};
  if(path===root+'/workers/scripts?per_page=100')return ok(workerNames.slice(0,truncated?workerNames.length-1:workerNames.length).map(id=>({id})));
  if(path.endsWith('/settings'))return ok({bindings:bound&&path.includes('test-worker-0')?[{name:'DB',type:'d1',database_id:ledger}]:[]});
  const workerPath=workerNames.find(n=>path.startsWith(root+'/workers/scripts/'+n+'/'));
  if(workerPath&&workerPath!==staging){
   const workerPrefix=root+'/workers/scripts/'+workerPath;
   const id='00000000-0000-4000-8000-'+String(workerNames.indexOf(workerPath)+1).padStart(12,'0');
   if(path===workerPrefix+'/deployments?per_page=1'){
    const calls=seen.filter(x=>x.path===path).length;
    return ok({deployments:[{versions:missingTraffic&&workerPath==='test-worker-0'?[]:[{version_id:activeDrift&&workerPath==='test-worker-0'&&calls>1?'00000000-0000-4000-8000-999999999999':id,percentage:100}]}]});
   }
   if(path===workerPrefix+'/versions/'+id)return ok({id,resources:{bindings:bound&&workerPath==='test-worker-0'?[{name:'DB',type:'d1',database_id:ledger}]:[]}});
  }
  if(path===prefix+'/deployments?per_page=1')return ok({deployments:[{versions:[{version_id:drift?'wrong':active,percentage:100}]}]});
  if(path===prefix+'/versions/'+active)return ok({id:active,resources:{bindings:[]}});
  if(path===prefix+'/subdomain')return ok({enabled:false,previews_enabled:preview});
  if(path===prefix+'/schedules')return ok({schedules:[]});
  if(path===root+'/workers/domains')return {...ok([{service:'other-worker'}]),result_info:{page:1,count:1,per_page:1,total_count:domainsIncomplete?2:1}};
  if(path==='/zones?account.id='+account+'&per_page=50')return page([{id:zone,name:'getborai.com'}]);
  if(path==='/zones/'+zone+'/workers/routes')return ok([]);
  throw Error('unexpected mock request');
 };
 return {request,seen};
}
test('fresh ledger metadata collector only uses GET and bounded SELECT',async()=>{
 const {request,seen}=mock();
 const {result}=await collectLedgerEvidence({request,account});
 assert.equal(result.objects,127);assert.equal(result.tables,25);assert.equal(result.workers,27);
 assert.equal(result.authorized,false);
 assert.ok(seen.some(x=>x.method==='POST'));
 assert.ok(seen.every(x=>x.method==='GET'||x.sql.startsWith('SELECT ')));
});
test('fresh collector fails closed on dirty ledger, active access, staging drift and incomplete inventory',async()=>{
 for(const flags of [{dirty:true},{bound:true},{preview:true},{truncated:true},{drift:true},{d1Incomplete:true},{domainsIncomplete:true}]){
  const {request}=mock(flags);
  await assert.rejects(collectLedgerEvidence({request,account}));
 }
});

test('safe live diagnostics reveal only allowlisted stage and HTTP status',async()=>{
 let stage;
 const request=createReadOnlyRequester({account,token:'test-secret',onStage:s=>{stage=s;},fetchImpl:async()=>({ok:false,status:403})});
 await assert.rejects(request('POST',root+'/d1/database/'+ledger+'/query',{sql:'SELECT 1'}),err=>{
  assert.deepEqual(safeDiagnostic(stage,err),{stage:'d1-counts',kind:'http',httpStatus:403});return true;
 });
 assert.deepEqual(safeDiagnostic('secret-input',Error('secret-body')),{stage:'unknown',kind:'validation'});
 const network=createReadOnlyRequester({account,token:'test-secret',fetchImpl:async()=>{throw Error('secret-response');}});
 await assert.rejects(network('GET',root+'/workers/scripts'),err=>safeDiagnostic('worker-inventory',err).kind==='network'&&!JSON.stringify(safeDiagnostic('worker-inventory',err)).includes('secret'));
 let called=false;
 const guarded=createReadOnlyRequester({account,token:'test-secret',fetchImpl:async()=>{called=true;}});
 await assert.rejects(guarded('POST',root+'/workers/scripts',{sql:'SELECT 1'}));
 assert.equal(called,false);
});

test('separate zone credential is used exclusively for the exact GET routes endpoint',async()=>{
 const calls=[];
 const request=createReadOnlyRequester({account,token:'deployment-test-token',zoneRoutesToken:'route-test-token',fetchImpl:async(url,opts)=>{
  calls.push({url,method:opts.method,auth:opts.headers.Authorization});
  return {ok:true,json:async()=>({success:true,result:[]})};
 }});
 const route='/zones/'+zone+'/workers/routes';
 await request('GET',route);
 await request('GET',root+'/workers/scripts');
 await request('GET','/zones?account.id='+account);
 await request('POST',root+'/d1/database/'+ledger+'/query',{sql:'SELECT 1'});
 await request('GET',route+'?other=1');
 await assert.rejects(request('PUT',route,{}));
 assert.deepEqual(calls.map(x=>x.auth),['Bearer route-test-token','Bearer deployment-test-token','Bearer deployment-test-token','Bearer deployment-test-token','Bearer deployment-test-token']);
 const fallback=createReadOnlyRequester({account,token:'deployment-test-token',fetchImpl:async(url,opts)=>{assert.equal(opts.headers.Authorization,'Bearer deployment-test-token');return {ok:true,json:async()=>({success:true,result:[]})};}});
 await fallback('GET',route);
});

test('post-binding inventory checks deployed versions, not latest settings',async()=>{
 const {request,seen}=mock({postBinding:true});
 const {result}=await collectLedgerEvidence({request,account,postBinding:true});
 assert.equal(result.workers,28);assert.equal(result.authorized,false);
 assert.ok(!seen.some(x=>x.path.endsWith('/settings')));
 assert.ok(seen.some(x=>x.path.includes('/ai-command-center/versions/')));
});
test('post-binding inventory fails closed on active ledger access, missing traffic or traffic drift',async()=>{
 for(const flags of [{bound:true},{activeDrift:true},{missingTraffic:true}]){
  const {request}=mock({...flags,postBinding:true});
  await assert.rejects(collectLedgerEvidence({request,account,postBinding:true}));
 }
});

// No private production bundle is embedded in tests. Synthetic metadata must
// reach the digest gate, then be rejected if even one byte differs.
test('modern postbinding proof rejects incomplete inventories, unexpected containers, history and modified module bytes',async()=>{
 const root='/accounts/'+account+'/workers/workers';
 const prodId='67f8e31e57a4460d8ce6cbf87f9c4b24',emptyId='66be30ac6aed4521be9a0c0e53e1a08b';
 const legacyNames=['ai-command-center',...Array.from({length:27},(_,i)=>'worker-'+i)];
 const empty={id:emptyId,name:'bor-ai-python-analysis',deployed_on:null,subdomain:{enabled:false,previews_enabled:false}};
 const workers=legacyNames.map((name,i)=>({name,id:i===0?prodId:String(i).padStart(32,'0'),deployed_on:'2026-12-15T00:00:00Z'})).concat(empty);
 const refs={workers:[],domains:[],dispatch_namespace_outbounds:[],durable_objects:[],queues:[]};
 for(const mode of ['incomplete','missing','unexpected','references','history','digest']){
  const seen=[];
  const request=async(method,path)=>{
   assert.equal(method,'GET');seen.push(path);
   if(path===root+'?page=1&per_page=100'){
    const result=mode==='missing'?workers.slice(1):mode==='unexpected'?workers.map(w=>w.id===emptyId?{...w,name:'unexpected'}:w):workers;
    return {result,result_info:{page:1,per_page:100,count:result.length,total_count:mode==='incomplete'?30:result.length}};
   }
   if(path===root+'/'+emptyId)return {result:empty};
   if(path===root+'/'+emptyId+'/references')return {result:{...empty,references:{...refs,workers:mode==='references'?[{}]:[]}}};
   if(path===root+'/'+emptyId+'/versions?page=1&per_page=100'){
    const result=mode==='history'?[{}]:[];
    return {result,result_info:{page:1,per_page:100,count:result.length,total_count:result.length}};
   }
   if(path===root+'/'+prodId+'/versions/bf95756d-dff1-4861-b469-20bae22f045b?include=modules')return {result:{id:'bf95756d-dff1-4861-b469-20bae22f045b',main_module:'index.js',modules:[{name:'index.js',content_type:'application/javascript+module',content_base64:Buffer.alloc(1100659).toString('base64')}]}};
   throw Error('unexpected request');
  };
  const errors={incomplete:/incomplete modern Worker inventory/,missing:/modern inventory drift/,unexpected:/unexpected modern-only Worker/,references:/modern-only container references/,history:/unexpected modern-only version/,digest:/exact module digest mismatch/};
  await assert.rejects(verifyModernV759Evidence({request,account,legacyNames}),errors[mode]);
  if(mode==='digest')assert.ok(seen.some(p=>p.includes('?include=modules')));
 }
});
