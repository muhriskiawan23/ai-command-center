// Isolated native Workerd+D1 billing regression, never deploy.
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {setTimeout as sleep} from 'node:timers/promises';
const wrangler=process.env.BOR_LOCAL_WRANGLER;
const expectedWranglerVersion=process.env.BOR_LOCAL_WRANGLER_VERSION;
assert.ok(wrangler?.startsWith('/'),'absolute pinned Wrangler required');
assert.match(expectedWranglerVersion??'',/^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$/,'exact BOR_LOCAL_WRANGLER_VERSION required');
const versionEnv={PATH:process.env.PATH??'',HOME:process.env.HOME??tmpdir(),CI:'true',
 WRANGLER_SEND_METRICS:'false',CLOUDFLARE_API_TOKEN:'',CLOUDFLARE_ACCOUNT_ID:''};
const versionCheck=spawnSync(wrangler,['--version'],{env:versionEnv,encoding:'utf8',timeout:15000,maxBuffer:256*1024});
assert.equal(versionCheck.status,0,'unable to execute pinned Wrangler: '+String(versionCheck.error??versionCheck.stderr??'').slice(-1200));
const versionOutput=String(versionCheck.stdout??'')+'\\n'+String(versionCheck.stderr??'');
const versionMatch=versionOutput.match(/\\bwrangler\\s+v?(\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?)/i);
assert.ok(versionMatch,'unable to read Wrangler version from --version output');
assert.equal(versionMatch[1],expectedWranglerVersion,'Wrangler version does not match BOR_LOCAL_WRANGLER_VERSION');
const root=mkdtempSync(join(tmpdir(),'bor-native-billing-')),persist=join(root,'state'),configPath=join(root,'wrangler.json');
const dbName='bor-native-billing-synthetic';
const config={name:dbName,main:fileURLToPath(new URL('./billing-native-fixture-worker.mjs',import.meta.url)),
 compatibility_date:'2026-01-01',workers_dev:false,preview_urls:false,
 d1_databases:[{binding:'DB',database_name:dbName,database_id:'00000000-0000-4000-8000-000000000098'}]};
const env={PATH:process.env.PATH,HOME:root,TMPDIR:root,CI:'true',WRANGLER_SEND_METRICS:'false',CLOUDFLARE_API_TOKEN:'',CLOUDFLARE_ACCOUNT_ID:''};
const migrations=['0001_staging_identity.sql','0002_billing_core.sql','0003_invoice_reference_guard.sql',
 '0004_invoice_recovery.sql','0005_daily_invoice_quota.sql','0006_callback_diagnostic_buckets.sql',
 '0007_synthetic_usage_reservations.sql','0008_synthetic_provider_journal.sql','0009_synthetic_provider_budget.sql',
 '0010_synthetic_atomic_settlement.sql','0011_synthetic_cross_day_exposure.sql','0012_synthetic_core_billing_scope.sql','0013_synthetic_typed_settlement.sql','0014_synthetic_mixed_core_scope.sql','0015_synthetic_gateway_handoff.sql','0016_synthetic_artifact_outbox.sql'];
let child,logs='';
async function stop(){
 if(!child)return;
 const p=child;child=null;
 if(p.exitCode!==null)return;
 const done=new Promise(resolve=>p.once('exit',resolve));
 try{process.kill(-p.pid,'SIGTERM')}catch{}
 await Promise.race([done,sleep(2500)]);
 try{process.kill(-p.pid,'SIGKILL')}catch{}
 await Promise.race([done,sleep(1000)]);
}
async function start(){
 const socket=createServer();await new Promise((resolve,reject)=>{socket.once('error',reject);socket.listen(0,'127.0.0.1',resolve)});
 const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
 const base='http://127.0.0.1:'+port;
 child=spawn(wrangler,['dev','--local','--config',configPath,'--persist-to',persist,'--ip','127.0.0.1','--port',String(port)],{env,detached:true,stdio:['ignore','pipe','pipe']});
 for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{logs=(logs+chunk.toString()).slice(-16000)});
 for(let i=0;i<100;i++){if(child.exitCode!==null)break;try{const r=await fetch(base+'/health',{signal:AbortSignal.timeout(2000)});if(r.ok&&(await r.json()).localFixture===true)return base;}catch{}await sleep(300);}
 throw Error('native billing worker did not start');
}
async function phase(base,path,expected){
 const r=await fetch(base+path,{method:'POST',signal:AbortSignal.timeout(45000)});
 const body=await r.json();assert.equal(r.status,200,JSON.stringify(body));assert.equal(body.cases.length,expected);
 assert.equal(body.providerBindings,0);assert.equal(body.remoteDatabase,false);return body;
}
try{
 writeFileSync(configPath,JSON.stringify(config));
 const sqlPath=join(root,'seed.sql');
 writeFileSync(sqlPath,migrations.map(name=>readFileSync(new URL('../../staging/billing/migrations/'+name,import.meta.url),'utf8')).join('\n'));
 const seed=spawnSync(wrangler,['d1','execute',dbName,'--local','--config',configPath,'--persist-to',persist,'--file',sqlPath,'--yes'],{env,encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024});
 assert.equal(seed.status,0,'local D1 migration failure: '+String(seed.stderr).slice(-3500));
 const first=await phase(await start(),'/phase-one',7);
 await stop();
 const base=await start();
 const second=await phase(base,'/phase-two',7);
 const core=await phase(base,'/phase-core',4);
 const typed=await phase(base,'/phase-typed',3);
 const mixed=await phase(base,'/phase-mixed',3);
 const gateway=await phase(base,'/phase-gateway',2);
 const outbox=await phase(base,'/phase-outbox',1);
 await stop();
 const recovered=await phase(await start(),'/phase-outbox-recovery',2);
 await stop();
 const recovery=await phase(await start(),'/phase-recovery-worker',4);
 await stop();
 const recoveryRestart=await phase(await start(),'/phase-recovery-worker-restart',2);
 await stop();
 console.log(JSON.stringify({runtime:'native local Workerd + D1',migrations:migrations.length,pass:first.cases.length+second.cases.length+core.cases.length+typed.cases.length+mixed.cases.length+gateway.cases.length+outbox.cases.length+recovered.cases.length+recovery.cases.length+recoveryRestart.cases.length,
 cases:[...first.cases,...second.cases,...core.cases,...typed.cases,...mixed.cases,...gateway.cases,...outbox.cases,...recovered.cases,...recovery.cases,...recoveryRestart.cases],localWorkerRestart:true,recoveryWorkerRestart:true,syntheticInvocations:first.syntheticInvocations+second.syntheticInvocations+core.syntheticInvocations+typed.syntheticInvocations+mixed.syntheticInvocations+gateway.syntheticInvocations+outbox.syntheticInvocations+recovered.syntheticInvocations+recovery.syntheticInvocations+recoveryRestart.syntheticInvocations,
 providerBindings:0,remoteDatabase:false},null,2));
}catch(e){console.error(logs.slice(-6000));throw e}
finally{await stop();rmSync(root,{recursive:true,force:true});}
