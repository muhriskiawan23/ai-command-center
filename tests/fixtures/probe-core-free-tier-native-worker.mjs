// Local workerd/Miniflare scheduled-event probe. No remote or persistent bindings.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFile,realpath} from 'node:fs/promises';
import {resolve,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const sha=b=>createHash('sha256').update(b).digest('hex');
const stages=['memory_setup','chat_research','studio','multi_agent','automation_consent','automation_tick','durable_agent','forge_proof','cleanup'];
const entry='evaluation/hosted-app-free-tier-worker.mjs';
const anchor='1199cd15ad54ee1b409063db10ec69d9057c3b9b';
const cron='* * * * *';
const rows=async(db,sql,...args)=>(await db.prepare(sql).bind(...args).all()).results;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
async function checkedBatch(db,items){const r=await db.batch(items);assert.ok(Array.isArray(r)&&r.length===items.length&&r.every(x=>x?.success===true),'unconfirmed_batch');return r;}
export async function loadPacket(directory){
 const root=await realpath(directory),m=JSON.parse(await readFile(resolve(root,'packet.json'),'utf8'));
 assert.equal(m.scope,'local-native-worker-qa-only');assert.equal(m.entrypoint,entry);assert.equal(m.sourceAnchor,anchor);
 assert.match(m.sourceTree,/^[a-f0-9]{40}$/);assert.match(m.sourceCommit,/^[a-f0-9]{40}$/);
 assert.ok(Array.isArray(m.modules)&&m.modules.length>0&&m.modules.length<250);assert.equal(m.modules[0].path,entry);
 assert.equal(sha(JSON.stringify(m.modules)),m.moduleDigest);
 const seen=new Set(),modules=[];
 for(const item of m.modules){
  assert.ok(/^(src|evaluation)\/[A-Za-z0-9_./-]+\.m?js$/.test(item.path)||['public/image-intent.js','public/media-validation.js'].includes(item.path),'module_path_denied');assert.ok(!item.path.split('/').some(p=>p==='.'||p==='..'||p===''));assert.ok(!seen.has(item.path));seen.add(item.path);
  const path=resolve(root,'modules',item.path),actual=await realpath(path);assert.equal(actual,path);assert.ok(actual.startsWith(root+sep+'modules'+sep));
  const data=await readFile(actual);assert.equal(data.length,item.bytes);assert.equal(sha(data),item.sha256);
  modules.push({type:'ESModule',path:actual,contents:data.toString('utf8')});
 }
 const schemaBytes=await readFile(resolve(root,'schema-statements.json'));assert.equal(sha(schemaBytes),m.schemaDigest);
 const sql=JSON.parse(schemaBytes);assert.ok(Array.isArray(sql)&&sql.length>0&&sql.length<300&&sql.every(s=>typeof s==='string'&&s.length>0));
 return {root,m,modules,sql};
}
// Keep receipt validation separate from Miniflare installation; contract tests
// can inject a local fake, but only the CLI labels results native-local.
export async function checkScheduledEvents(db,worker){
 let before=[];
 for(const [i,stage] of stages.entries()){
  const outcome=await worker.scheduled({cron});assert.equal(outcome?.outcome,'ok','scheduled_runtime_failure');assert.equal(outcome.noRetry,true,'scheduled_no_retry_unconfirmed');
  const [g]=await rows(db,'SELECT candidate,mode,expires_at,evidence_json FROM hosted_app_qa_control WHERE id=1');
  const [p]=await rows(db,'SELECT candidate,stage,receipts_json FROM hosted_app_qa_stage_progress WHERE id=1');
  assert.equal(g?.candidate,anchor);assert.equal(p?.candidate,anchor);assert.equal(p.stage,i+1,'stage_not_advanced');
  assert.equal(g.mode,i===stages.length-1?'passed':'armed');assert.ok(i===stages.length-1?g.expires_at===0:g.expires_at>Date.now());
  const receipts=JSON.parse(p.receipts_json),e=JSON.parse(g.evidence_json);assert.ok(same(e.receipts,receipts)&&e.candidate===anchor&&e.mode===g.mode&&e.providerInvocation===false);
  assert.equal(receipts.length,i+1);assert.ok(same(receipts.slice(0,i),before),'receipt_history_changed');
  const r=receipts[i];assert.equal(r.stage,stage);assert.equal(r.passed,true);assert.equal(r.syntheticProviders,true);assert.equal(r.externalDispatch,false);assert.ok(Number.isInteger(r.d1Calls)&&r.d1Calls>=1&&r.d1Calls<=50);assert.ok(Array.isArray(r.cases)&&r.cases.length>0);
  for(const q of ['SELECT count(*) n FROM sessions WHERE expires_at>unixepoch()','SELECT count(*) n FROM core_automation_schedules WHERE revoked=0'])assert.equal((await rows(db,q))[0].n,0);
  before=receipts;
 }
 assert.equal((await rows(db,'PRAGMA foreign_key_check')).length,0);
 const [saved]=await rows(db,'SELECT * FROM hosted_app_qa_control');const [progress]=await rows(db,'SELECT * FROM hosted_app_qa_stage_progress');
 const after=await worker.scheduled({cron});assert.equal(after?.outcome,'ok');assert.equal(after.noRetry,true);assert.ok(same((await rows(db,'SELECT * FROM hosted_app_qa_control'))[0],saved));assert.ok(same((await rows(db,'SELECT * FROM hosted_app_qa_stage_progress'))[0],progress));
 assert.equal((await worker.fetch('http://qa.invalid/')).status,404);return before;
}
async function main(){
 const [directory,modulePath]=process.argv.slice(2);assert.ok(directory&&modulePath&&!modulePath.startsWith('-'),'usage: node probe-core-free-tier-native-worker.mjs <packet-directory> <installed-miniflare-entry>');
 const packet=await loadPacket(directory),{Miniflare}=await import(pathToFileURL(await realpath(modulePath)).href);assert.equal(typeof Miniflare,'function');
 let denied=0,mf;
 try{
  mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,modulesRoot:resolve(packet.root,'modules'),modules:packet.modules,compatibilityDate:'2026-10-28',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:randomUUID()},d1Persist:false,outboundService:()=>{denied++;throw Error('qa_external_network_denied')}});
  const db=await mf.getD1Database('DB'),worker=await mf.getWorker();
  for(let i=0;i<packet.sql.length;i+=20)await checkedBatch(db,packet.sql.slice(i,i+20).map(s=>db.prepare(s)));
  await checkedBatch(db,[db.prepare("INSERT INTO hosted_app_qa_control VALUES(1,?,'off',0,NULL)").bind(anchor),db.prepare("INSERT INTO hosted_app_qa_stage_progress VALUES(1,?,0,NULL,'[]')").bind(anchor)]);
  assert.equal((await rows(db,'SELECT count(*) n FROM users'))[0].n,0);assert.equal((await rows(db,'PRAGMA foreign_key_check')).length,0);
  const off=await worker.scheduled({cron});assert.equal(off.outcome,'ok');assert.equal(off.noRetry,true);assert.equal((await rows(db,'SELECT stage FROM hosted_app_qa_stage_progress'))[0].stage,0);
  const arm=await db.prepare("UPDATE hosted_app_qa_control SET mode='armed',expires_at=? WHERE id=1 AND mode='off' AND candidate=?").bind(Date.now()+14*60000,anchor).run();assert.equal(arm.success,true);assert.equal(arm.meta.changes,1);
  const receipts=await checkScheduledEvents(db,worker);assert.equal(denied,0,'unexpected_external_network_attempt');
  console.log(JSON.stringify({scope:'native-local-worker-and-d1-scheduled',sourceCommit:packet.m.sourceCommit,sourceTree:packet.m.sourceTree,moduleDigest:packet.m.moduleDigest,receipts,hosted:false,hostedCpuVerified:false,externalDispatch:false},null,2));
 }finally{await mf?.dispose();}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
