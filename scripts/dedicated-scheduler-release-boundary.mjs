// Offline-only separate Worker boundary. No Cloudflare requests or deployment.
import {createHash} from 'node:crypto';
import {prepareCompactV3Candidate} from './compact-v3-release-boundary.mjs';
export const SCHEDULER_NAME='bor-ai-review-scheduler';
export const SCHEDULER_DIGEST='2da9c7efdd25fbe993946e24a32d171c5ff900af490bd6d3894899f9d283ff3d';
const db='d71231a9-9a04-471c-b904-d1bc843940aa';
const fail=()=>{throw Error('dedicated scheduler boundary mismatch');};
export function prepareDedicatedScheduler({snapshot,mainSchedules,workerInventory}={}){
 // Reuse exact v757 validation, including phase-one profile v1; do NOT apply its v3 delta.
 prepareCompactV3Candidate(snapshot);
 if(!Array.isArray(mainSchedules)||mainSchedules.length!==0||!Array.isArray(workerInventory)||
 !workerInventory.length||workerInventory.some(x=>typeof x!=='string'||!x)||
 new Set(workerInventory).size!==workerInventory.length||!workerInventory.includes('ai-command-center')||
 workerInventory.includes(SCHEDULER_NAME))fail();
 return {name:SCHEDULER_NAME,mainModule:'index.js',compatibilityDate:'2026-10-28',
 compatibilityFlags:['nodejs_compat'],bindings:[{name:'DB',type:'d1',database_id:db},{name:'BOR_REVIEW_SCHEDULER_PROFILE',type:'plain_text',text:'disabled'}],
 workersDev:false,previewsEnabled:false,routes:[],schedules:[],bundleSha256:SCHEDULER_DIGEST,
 authorized:false,uploadAuthorized:false,cronAuthorized:false};
}
export function verifyDedicatedDarkCandidate({plan,version,modules,ingress,mainDeployment,mainSchedules}={}){
 if(plan?.name!==SCHEDULER_NAME||plan.bundleSha256!==SCHEDULER_DIGEST||plan.authorized!==false||
 plan.uploadAuthorized!==false||plan.cronAuthorized!==false||
 !Array.isArray(mainDeployment?.versions)||mainDeployment.versions.length!==1||
 mainDeployment.versions[0].version_id!=='32cc771f-3e48-48bf-8eb5-228ee4952631'||
 mainDeployment.versions[0].percentage!==100||!Array.isArray(mainSchedules)||mainSchedules.length!==0)fail();
 if(!version||version.main_module!=='index.js'||version.compatibility_date!=='2026-10-28'||
 JSON.stringify(version.compatibility_flags)!=='["nodejs_compat"]'||!Array.isArray(version.bindings)||version.bindings.length!==2||
 !version.bindings.some(x=>x.name==='DB'&&x.type==='d1'&&x.database_id===db)||
 !version.bindings.some(x=>x.name==='BOR_REVIEW_SCHEDULER_PROFILE'&&x.type==='plain_text'&&x.text==='disabled')||
 !Array.isArray(version.urls)||version.urls.length!==0)fail();
 if(ingress?.workersDev!==false||ingress.previewsEnabled!==false||
 !Array.isArray(ingress.routes)||ingress.routes.length||!Array.isArray(ingress.schedules)||ingress.schedules.length)fail();
 if(!Array.isArray(modules)||modules.length!==1||modules[0].name!=='index.js'||
 modules[0].content_type!=='application/javascript+module'||typeof modules[0].content_base64!=='string'||
 createHash('sha256').update(Buffer.from(modules[0].content_base64,'base64')).digest('hex')!==SCHEDULER_DIGEST)fail();
 return {name:SCHEDULER_NAME,dark:true,mainUnchanged:true,authorized:false,cronAuthorized:false,
 pending:['exact hosted active-path CPU','release approval','production rollback evidence']};
}
