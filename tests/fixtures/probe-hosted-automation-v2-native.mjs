import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {mkdtemp,readFile,readdir,rm,writeFile,mkdir,copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {loadCoreResearchStagingMigration} from '../../scripts/prepare-core-research-staging.mjs';
import {loadCoreStudioReportStagingMigration} from '../../scripts/prepare-core-studio-report-staging.mjs';
import {CONTROL_SQL,SOURCE_ANCHOR} from '../../evaluation/hosted-app-free-tier-worker.mjs';
const cli=process.argv[2],artifact=process.argv[3],mode=process.argv[4]??'metered';
assert.ok(['metered','lean','single','v3','dedicated','direct','direct-scan8'].includes(mode));
const scan8=mode==='direct-scan8',direct=mode==='direct'||scan8,dedicated=mode==='dedicated',v3=mode==='v3',single=mode==='single'||v3||dedicated,lean=mode==='lean',control=direct?'direct_scheduler_fixture_control':dedicated?'hosted_review_scheduler_control':v3?'hosted_automation_v3_control':single?'hosted_automation_single_control':lean?'hosted_automation_v2_lean_control':'hosted_automation_v2_cpu_control';
assert.ok(cli?.startsWith('/')&&artifact?.startsWith('/'));
assert.ok(!process.env.CLOUDFLARE_API_TOKEN&&!process.env.CLOUDFLARE_ACCOUNT_ID);
const root=fileURLToPath(new URL('../../',import.meta.url));
const sourceCommit=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
assert.match(sourceCommit,/^[a-f0-9]{40}$/);
assert.equal(sourceCommit,process.env.EXPECTED_HEAD);
const require=createRequire(pathToFileURL(cli));
const {Miniflare,convertV4MiniflareOptions}=await import(pathToFileURL(require.resolve('miniflare')).href);
const {unstable_splitSqlQuery}=await import(pathToFileURL(cli).href);
const dir=await mkdtemp(join(tmpdir(),'bor-hosted-v2-')),out=join(dir,'bundle'),config=join(dir,'wrangler.json'),id=randomUUID();
const run='qa-v2-0123456789abcdef01234567',owner='qa-v2-cpu-owner',scope='qa-v2-cpu-workspace',cron='7,17,27,37,47,57 * * * *';
const CONTROL=`CREATE TABLE ${control}(id INTEGER PRIMARY KEY CHECK(id=1),run_id TEXT NOT NULL,mode TEXT NOT NULL,expires_at INTEGER NOT NULL,expected_generation INTEGER NOT NULL,receipt TEXT)`;
let mf,denied=0;
try{
 await writeFile(config,JSON.stringify({name:'bor-hosted-v2-local',main:join(root,direct?'src/core/automation/review-scheduler-entrypoint.js':dedicated?'evaluation/hosted-review-scheduler-worker.mjs':v3?'evaluation/hosted-automation-v3-worker.mjs':single?'evaluation/hosted-automation-single-worker.mjs':lean?'evaluation/hosted-automation-v2-lean-worker.mjs':'evaluation/hosted-automation-v2-cpu-worker.mjs'),compatibility_date:'2026-10-28',compatibility_flags:['nodejs_compat'],workers_dev:false,preview_urls:false,vars:direct?{BOR_REVIEW_SCHEDULER_PROFILE:'disabled'}:{QA_RUN_ID:run},d1_databases:[{binding:'DB',database_name:'bor-hosted-v2-local',database_id:id,remote:false}]}));
 execFileSync(process.execPath,[cli,'deploy','--dry-run','--experimental-auto-create=false','--config',config,'--outdir',out],{cwd:root,stdio:'inherit'});
 const names=await readdir(out),scripts=names.filter(n=>n.endsWith('.js')||n.endsWith('.mjs'));
 assert.equal(scripts.length,1);const script=join(out,scripts[0]),bytes=await readFile(script),digest=createHash('sha256').update(bytes).digest('hex');
 mf=new Miniflare(convertV4MiniflareOptions({host:'127.0.0.1',port:0,cf:false,modulesRoot:out,modules:[{type:'ESModule',path:script,contents:bytes.toString('utf8')}],compatibilityDate:'2026-10-28',compatibilityFlags:['nodejs_compat'],bindings:direct?{BOR_REVIEW_SCHEDULER_PROFILE:scan8?'review-single-scan8-experiment':'review-single-v1'}:{QA_RUN_ID:run},d1Databases:{DB:id},d1Persist:false,outboundService:()=>{denied++;throw Error('qa_external_network_denied')}}));
 const db=await mf.getD1Database('DB'),worker=await mf.getWorker();
 const migrations=(await readdir(join(root,'migrations'))).filter(x=>x.endsWith('.sql')).sort();
 const load=p=>readFile(join(root,p),'utf8');
 const schema=[...await Promise.all(migrations.map(x=>load('migrations/'+x))),loadCoreResearchStagingMigration().sql,loadCoreStudioReportStagingMigration().sql,await load('evaluation/core-automation-schedule.sql'),await load('evaluation/core-automation-consent.sql'),CONTROL_SQL,CONTROL];
 const statements=unstable_splitSqlQuery(schema.join('\n'));
 for(let i=0;i<statements.length;i+=20){const r=await db.batch(statements.slice(i,i+20).map(s=>db.prepare(s)));assert.ok(r.every(x=>x.success===true));}
 const p=(sql,...args)=>db.prepare(sql).bind(...args);
 const now=Math.floor(Date.now()/1000),due=now-5;
 const seed=[
  p("INSERT INTO hosted_app_qa_control VALUES(1,?,'passed',0,?)",SOURCE_ANCHOR,'historical-evidence'),
  p(`INSERT INTO ${control} VALUES(1,?,'armed',?,0,NULL)`,run,now+600),
  p('INSERT INTO users(id,email,created_at,updated_at) VALUES(?,?,?,?)',owner,'qa-v2-cpu@example.invalid',now,now),
  p('INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES(?,?,?,?)',scope,owner,'Synthetic QA only',now)
 ];
 for(let i=0;i<32;i++){
  const sid='fixture-'+String(i).padStart(2,'0'),ref='cpu-consent-'+i;
  seed.push(p('INSERT INTO core_automation_schedules(user_id,workspace_id,schedule_id,consent_version,consent_ref,interval_seconds,next_due) VALUES(?,?,?,1,?,60,?)',owner,scope,sid,ref,due));
  if(i>=29)seed.push(p('INSERT INTO core_automation_consents(user_id,workspace_id,schedule_id,consent_version,consent_ref,interval_seconds,issued_at,first_due,expires_at) VALUES(?,?,?,1,?,60,?,?,?)',owner,scope,sid,ref,now-65,due,now+600));
 }
 assert.ok((await db.batch(seed)).every(x=>x.success===true));
 const gate=()=>db.prepare(`SELECT * FROM ${control}`).first();
 const historical=()=>db.prepare('SELECT * FROM hosted_app_qa_control').first();
 const saved=await historical(),before=await gate();
 if(direct){
  const count=async table=>Number((await db.prepare('SELECT count(*) n FROM '+table).first()).n);
  const checkpoint=()=>db.prepare('SELECT generation,cursor_json,lease_id,lease_until FROM core_automation_tick_state WHERE id=1').first();
  const initial=await checkpoint();
  const bad=await worker.scheduled({cron:'* * * * *'});
  assert.equal(bad.outcome,'ok');assert.deepEqual(await checkpoint(),initial);
  assert.equal(await count('core_tasks'),0);
  // Only the actual production entrypoint is bundled. No evaluation wrapper, remote database,
  // provider binding, or real credentials. Three eligible schedules should enqueue individually.
  const expectedCounts=scan8?[0,0,0,1,2,3]:[1,2,3];
  for(let i=1;i<=expectedCounts.length;i++){
   const r=await worker.scheduled({cron});assert.equal(r.outcome,'ok');assert.equal(r.noRetry,true);
   const cp=await checkpoint();assert.equal(cp.generation,initial.generation+i);
   assert.equal(cp.lease_id,null);assert.equal(cp.lease_until,null);
   const expected=expectedCounts[i-1];
   assert.equal(await count('core_tasks'),expected);assert.equal(await count('core_automation_occurrences'),expected);
   assert.equal(await count('core_task_journals'),expected);assert.equal(await count('core_task_events'),0);
  }
  const replay=await worker.scheduled({cron});assert.equal(replay.outcome,'ok');assert.equal(replay.noRetry,true);
  assert.equal(await count('core_tasks'),3);assert.equal(await count('core_automation_occurrences'),3);
  assert.equal(await count('core_task_journals'),3);assert.equal(await count('core_task_events'),0);
  assert.deepEqual(await gate(),before);assert.deepEqual(await historical(),saved);
  assert.equal((await worker.fetch('https://qa.invalid/')).status,404);assert.equal(denied,0);
  const manifest={scope:scan8?'experimental-scan8-direct-review-scheduler-native-local-bundle':'exact-direct-review-scheduler-native-local-bundle',profile:scan8?'review-single-scan8-experiment':'review-single-v1',observedTaskCounts:expectedCounts,sourceCommit,bundleSha256:digest,entrypoint:'index.js',sourceEntrypoint:'src/core/automation/review-scheduler-entrypoint.js',hosted:false,hostedCpuVerified:false,externalDispatch:false,syntheticTasks:3,replayDuplicate:false,historyUnchanged:true,deployAuthorized:false};
  await mkdir(artifact,{recursive:false});await copyFile(script,join(artifact,'index.js'));await writeFile(join(artifact,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
  console.log(JSON.stringify(manifest,null,2));
 }else{
 const off=await worker.scheduled({cron:'* * * * *'});assert.equal(off.outcome,'ok');assert.deepEqual(await gate(),before);
 const result=await worker.scheduled({cron});assert.equal(result.outcome,'ok');assert.equal(result.noRetry,true);
 const after=await gate();assert.equal(after.mode,'passed');assert.equal(after.expires_at,0);
 const receipt=JSON.parse(after.receipt);assert.equal(receipt.created,single?1:3);assert.equal(receipt.scanned,single?30:32);assert.equal(receipt.blocked,29);assert.equal(receipt.externalDispatch,false);if(single)assert.equal(receipt.probe,dedicated?'dedicated-review-scheduler':v3?'compact-v3-app':'single-checkpoint');else if(lean)assert.equal(receipt.probe,'lean');else assert.ok(receipt.calls<=33&&receipt.statements<=33);
 assert.deepEqual(await historical(),saved);assert.equal((await db.prepare('SELECT count(*) n FROM core_task_events').first()).n,0);
 const replay=await worker.scheduled({cron});assert.equal(replay.outcome,'ok');assert.equal(replay.noRetry,true);assert.deepEqual(await gate(),after);
 assert.equal((await worker.fetch('https://qa.invalid/')).status,404);assert.equal(denied,0);
 const manifest={scope:dedicated?'private-synthetic-hosted-dedicated-review-scheduler-bundle':v3?'private-synthetic-hosted-compact-v3-app-bundle':single?'private-synthetic-hosted-single-checkpoint-bundle':lean?'private-synthetic-hosted-v2-lean-bundle':'private-synthetic-hosted-v2-bundle',sourceCommit,bundleSha256:digest,entrypoint:'index.js',receipt,hosted:false,hostedCpuVerified:false,externalDispatch:false,terminalReplay:true,historyUnchanged:true};
 await mkdir(artifact,{recursive:false});await copyFile(script,join(artifact,'index.js'));await writeFile(join(artifact,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
 console.log(JSON.stringify(manifest,null,2));
 }
}finally{try{await mf?.dispose()}finally{await rm(dir,{recursive:true,force:true})}}
