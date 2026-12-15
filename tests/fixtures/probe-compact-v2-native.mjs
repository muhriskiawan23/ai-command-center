// Native-local Workerd + D1 only. No production binding, remote deployment,
// external provider or persistent storage. The QA anchor is fixture lineage.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {loadCoreResearchStagingMigration} from '../../scripts/prepare-core-research-staging.mjs';
import {loadCoreStudioReportStagingMigration} from '../../scripts/prepare-core-studio-report-staging.mjs';
import {CONTROL_SQL,STAGE_SQL,SOURCE_ANCHOR} from '../../evaluation/hosted-app-free-tier-worker.mjs';
import {checkScheduledEvents} from './probe-core-free-tier-native-worker.mjs';

const cli=process.argv[2];
assert.ok(cli&&cli.startsWith('/'),'absolute installed Wrangler CLI required');
const root=fileURLToPath(new URL('../../',import.meta.url));
const sourceCommit=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
assert.match(sourceCommit,/^[a-f0-9]{40}$/);
if(process.env.EXPECTED_HEAD)assert.equal(sourceCommit,process.env.EXPECTED_HEAD);
assert.ok(!process.env.CLOUDFLARE_API_TOKEN&&!process.env.CLOUDFLARE_ACCOUNT_ID,'no remote credentials allowed');
const require=createRequire(pathToFileURL(cli));
const {Miniflare,convertV4MiniflareOptions}=await import(pathToFileURL(require.resolve('miniflare')).href);
const {unstable_splitSqlQuery}=await import(pathToFileURL(cli).href);
assert.equal(typeof Miniflare,'function');
assert.equal(typeof convertV4MiniflareOptions,'function','Wrangler dependency must support v5 config conversion');
assert.equal(typeof unstable_splitSqlQuery,'function');
const dir=await mkdtemp(join(tmpdir(),'bor-compact-v2-native-'));
const config=join(dir,'wrangler.json'),out=join(dir,'bundle'),id=randomUUID();
let mf,denied=0;
try{
 // The evaluation module also exports SQL strings for Node tests; Workerd
 // accepts only handler/class exports at its entrypoint. Bundle a default-only wrapper.
 const entry=join(dir,'qa-entry.mjs');
 await writeFile(entry,'export {default} from '+JSON.stringify(join(root,'evaluation/hosted-app-free-tier-worker.mjs'))+';\n');
 await writeFile(config,JSON.stringify({name:'bor-compact-v2-native-local',main:entry,compatibility_date:'2026-10-28',compatibility_flags:['nodejs_compat'],workers_dev:false,preview_urls:false,d1_databases:[{binding:'DB',database_name:'bor-compact-v2-native-local',database_id:id,remote:false}]}));
 execFileSync(process.execPath,[cli,'deploy','--dry-run','--experimental-auto-create=false','--config',config,'--outdir',out],{cwd:root,stdio:'inherit',env:{...process.env,WRANGLER_SEND_METRICS:'false'}});
 const names=await readdir(out);
 const scripts=names.filter(n=>n.endsWith('.js')||n.endsWith('.mjs'));
 assert.equal(scripts.length,1,'unexpected bundle module count: '+JSON.stringify(names));
 const script=join(out,scripts[0]),bytes=await readFile(script);
 const digest=createHash('sha256').update(bytes).digest('hex');
 mf=new Miniflare(convertV4MiniflareOptions({host:'127.0.0.1',port:0,cf:false,modulesRoot:out,modules:[{type:'ESModule',path:script,contents:bytes.toString('utf8')}],compatibilityDate:'2026-10-28',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:id},d1Persist:false,outboundService:()=>{denied++;throw Error('qa_external_network_denied')}}));
 const db=await mf.getD1Database('DB'),worker=await mf.getWorker();
 const migrations=(await readdir(join(root,'migrations'))).filter(x=>x.endsWith('.sql')).sort();
 const paths=['evaluation/core-automation-schedule.sql','evaluation/core-automation-consent.sql','staging/core-chat-workspace-memory.sql','evaluation/core-task-outbox.sql','evaluation/core-approval.sql','evaluation/core-agent-effect.sql','evaluation/core-agent-fixture-effect.sql','staging/core-studio-cleanup-queue.sql'];
 const load=p=>readFile(join(root,p),'utf8');
 const schemas=[...await Promise.all(migrations.map(x=>load('migrations/'+x))),loadCoreResearchStagingMigration().sql,loadCoreStudioReportStagingMigration().sql,...await Promise.all(paths.map(load)),CONTROL_SQL,STAGE_SQL];
 const statements=unstable_splitSqlQuery(schemas.join('\n'));
 for(let i=0;i<statements.length;i+=20){const r=await db.batch(statements.slice(i,i+20).map(s=>db.prepare(s)));assert.ok(r.every(x=>x.success===true));}
 const seed=await db.batch([db.prepare("INSERT INTO hosted_app_qa_control VALUES(1,?,'off',0,NULL)").bind(SOURCE_ANCHOR),db.prepare("INSERT INTO hosted_app_qa_stage_progress VALUES(1,?,0,NULL,'[]')").bind(SOURCE_ANCHOR)]);
 assert.ok(seed.every(x=>x.success===true));
 const off=await worker.scheduled({cron:'* * * * *'});assert.equal(off.outcome,'ok');assert.equal(off.noRetry,true);
 assert.equal((await db.prepare('SELECT stage FROM hosted_app_qa_stage_progress').first()).stage,0);
 const arm=await db.prepare("UPDATE hosted_app_qa_control SET mode='armed',expires_at=? WHERE id=1 AND mode='off' AND candidate=?").bind(Date.now()+14*60000,SOURCE_ANCHOR).run();
 assert.equal(arm.success,true);assert.equal(arm.meta.changes,1);
 const receipts=await checkScheduledEvents(db,worker);
 const tick=receipts.find(x=>x.stage==='automation_tick');
 assert.ok(tick.cases.includes('compact_v2_disabled_profiles_no_work'));
 assert.ok(tick.cases.includes('actual_tick_no_external_dispatch'));
 assert.equal(denied,0);
 console.log(JSON.stringify({scope:'native-local-workerd-d1-compact-v2',sourceCommit,bundleSha256:digest,receipts,hosted:false,hostedCpuVerified:false,externalDispatch:false},null,2));
}finally{try{await mf?.dispose()}finally{await rm(dir,{recursive:true,force:true})}}
