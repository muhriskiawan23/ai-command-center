// Dedicated main-only, explicitly approved inactive upload controller.
// Never changes traffic, routes, schedules, secrets, or databases.
import {readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {buildV757DarkWranglerConfig} from './build-v757-dark-wrangler-config.mjs';
import {prepareV757DarkRelease,verifyV757DarkCandidate,classifyDarkUploadFailure} from './v757-dark-release-preflight.mjs';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const expectedSha=process.env.BOR_APPROVED_SHA;
if(process.env.GITHUB_REF!=='refs/heads/main'||process.env.GITHUB_EVENT_NAME!=='workflow_dispatch'||process.env.BOR_DARK_UPLOAD_CONFIRMATION!=='CONFIRM_INACTIVE_V757_CANDIDATE_ONLY'||!/^[a-f0-9]{40}$/.test(expectedSha??'')||process.env.GITHUB_SHA!==expectedSha)throw Error('main-only exact commit consent required');
const account=process.env.CLOUDFLARE_ACCOUNT_ID,token=process.env.CLOUDFLARE_API_TOKEN;
if(!/^[a-f0-9]{32}$/.test(account??'')||!token)throw Error('Cloudflare access unavailable');
const base='https://api.cloudflare.com/client/v4/accounts/'+account+'/workers/scripts/ai-command-center';
async function get(path){
 const res=await fetch(base+path,{headers:{Authorization:'Bearer '+token,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(20000)});
 if(!res.ok)throw Error('Cloudflare preflight HTTP '+res.status);
 const json=await res.json();if(json.success!==true)throw Error('Cloudflare preflight failed');return json.result;
}
async function assertSubdomainParity(){
 const state=await get('/subdomain');
 if(state?.enabled!==true||state?.previews_enabled!==false)throw Error('v757 subdomain baseline mismatch');
}
async function baseline(){
 await assertSubdomainParity();
 const deployment=(await get('/deployments?per_page=1'))?.deployments?.[0];
 const active=deployment?.versions?.[0]?.version_id;
 if(!uuid.test(active??''))throw Error('active version unavailable');
 const version=await get('/versions/'+active);
 prepareV757DarkRelease({deployment,version});
 return {deployment,version};
}
const snapshot=await baseline();
const latest=await get('/versions');
if((latest.items??latest.versions??latest)[0]?.id!==snapshot.version.id)throw Error('latest differs from active; strict inheritance review required');
const config=buildV757DarkWranglerConfig(JSON.parse(readFileSync('wrangler.jsonc','utf8')),snapshot);
const path='wrangler.v757-dark.generated.jsonc';
const output=process.env.RUNNER_TEMP+'/bor-v757-dark-upload.ndjson';
let created=false;
try{
 writeFileSync(path,JSON.stringify(config),{flag:'wx',mode:0o600});created=true;
 const command=spawnSync('npx',['--yes','wrangler@4.172.1','versions','upload','--config',path,'--strict','--keep-vars','--message','dark-github-sha:'+expectedSha],{encoding:'utf8',maxBuffer:8*1024*1024,env:{...process.env,CI:'true',WRANGLER_SEND_METRICS:'false',WRANGLER_OUTPUT_FILE_PATH:output}});
 if(command.status!==0){
  console.error(JSON.stringify({stage:'inactive_upload',...classifyDarkUploadFailure(command)}));
  throw Error('inactive upload failed; inspect Cloudflare versions before retry');
 }
 const entry=readFileSync(output,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).find(x=>x.type==='version-upload');
 const candidate=entry?.version_id;
 if(!uuid.test(candidate??'')||candidate===snapshot.version.id)throw Error('upload receipt invalid');
 const current=await baseline();
 if(current.version.id!==snapshot.version.id)throw Error('active deployment changed');
 const uploaded=await get('/versions/'+candidate);
 if(uploaded.id!==candidate)throw Error('candidate readback mismatch');
 verifyV757DarkCandidate(snapshot.version,uploaded);
 console.log(JSON.stringify({sourceCommit:expectedSha,activeVersion:snapshot.version.id,candidateVersion:candidate,activeTrafficUnchanged:true,bindingCount:62,authorized:false}));
}finally{if(created)unlinkSync(path);try{unlinkSync(output)}catch{}}
