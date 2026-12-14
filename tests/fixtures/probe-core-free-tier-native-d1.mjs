// Explicit local-only native D1 bridge for the staged QA runner. No remote
// binding, no deploy, no auto-download, no production configuration.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {loadCoreResearchStagingMigration} from '../../scripts/prepare-core-research-staging.mjs';
import {loadCoreStudioReportStagingMigration} from '../../scripts/prepare-core-studio-report-staging.mjs';
import {CONTROL_SQL,STAGE_SQL,SOURCE_ANCHOR,STAGES,runFreeTierTick} from '../../evaluation/hosted-app-free-tier-worker.mjs';
const modulePath=process.argv[2];
if(!modulePath||modulePath.startsWith('-'))throw Error('Pass an already installed Wrangler module path; no automatic download');
const {getPlatformProxy,unstable_splitSqlQuery}=await import(pathToFileURL(resolve(modulePath)));
assert.equal(typeof getPlatformProxy,'function');assert.equal(typeof unstable_splitSqlQuery,'function');
const root=new URL('../../',import.meta.url),dir=await mkdtemp(join(tmpdir(),'bor-free-tier-native-'));
let proxy;
try{
 const configPath=join(dir,'wrangler.json');
 await writeFile(configPath,JSON.stringify({name:'bor-free-tier-native-local',compatibility_date:'2026-10-28',d1_databases:[{binding:'DB',database_name:'bor-free-tier-native-local',database_id:randomUUID(),remote:false}]}));
 proxy=await getPlatformProxy({configPath,persist:false,remoteBindings:false,envFiles:[]});
 const db=proxy.env.DB;assert.ok(db?.prepare&&db?.batch,'native D1 unavailable');
 const migrations=(await readdir(new URL('migrations/',root))).filter(x=>x.endsWith('.sql')).sort();
 const paths=['evaluation/core-automation-schedule.sql','evaluation/core-automation-consent.sql','staging/core-chat-workspace-memory.sql','evaluation/core-task-outbox.sql','evaluation/core-approval.sql','evaluation/core-agent-effect.sql','evaluation/core-agent-fixture-effect.sql','staging/core-studio-cleanup-queue.sql'];
 const load=path=>readFile(new URL(path,root),'utf8');
 const schemas=[...await Promise.all(migrations.map(x=>load('migrations/'+x))),loadCoreResearchStagingMigration().sql,loadCoreStudioReportStagingMigration().sql,...await Promise.all(paths.map(load)),CONTROL_SQL,STAGE_SQL];
 const statements=unstable_splitSqlQuery(schemas.join('\n'));
 for(let i=0;i<statements.length;i+=25){const result=await db.batch(statements.slice(i,i+25).map(s=>db.prepare(s)));assert.ok(result.every(r=>r.success===true));}
 await db.batch([db.prepare('INSERT INTO hosted_app_qa_control VALUES(1,?,?,?,NULL)').bind(SOURCE_ANCHOR,'armed',Date.now()+14*60000),db.prepare("INSERT INTO hosted_app_qa_stage_progress VALUES(1,?,0,NULL,'[]')").bind(SOURCE_ANCHOR)]);
 const receipts=[];
 for(const stage of STAGES){const r=await runFreeTierTick({cron:'* * * * *'},{DB:db});assert.equal(r?.stage,stage);assert.equal(r.passed,true,JSON.stringify(r));assert.ok(r.d1Calls<=50);receipts.push(r);}
 const final=await db.batch([db.prepare('SELECT mode,expires_at FROM hosted_app_qa_control'),db.prepare('SELECT COUNT(*) n FROM sessions WHERE expires_at>unixepoch()'),db.prepare('SELECT COUNT(*) n FROM core_automation_schedules WHERE revoked=0'),db.prepare('PRAGMA foreign_key_check')]);
 assert.ok(final.every(r=>r.success===true));assert.deepEqual(final[0].results,[{mode:'passed',expires_at:0}]);assert.equal(final[1].results[0].n,0);assert.equal(final[2].results[0].n,0);assert.equal(final[3].results.length,0);
 console.log(JSON.stringify({scope:'native-local-d1-binding-node-app-router',node:process.version,sourceAnchor:SOURCE_ANCHOR,receipts,hosted:false,actualWorkerCpuLimitVerified:false,externalDispatch:false},null,2));
}finally{try{await proxy?.dispose()}finally{await rm(dir,{recursive:true,force:true})}}
