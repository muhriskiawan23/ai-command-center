// Exact consolidated source -> inactive production transition version. NEVER deploy or migrate.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {CLEANUP_SCHEMA_BINDING,CLEANUP_SCHEMA_VERSION,INITIAL_COMPACT_RELEASE_CONFIG,resolveCompactReleaseEnv,SAFETY_FLAGS,PHASE_ONE_FLAGS,MEMORY_FLAG,DEFERRED_FLAGS} from '../src/core/compact-release-config.js';
const account='1698b70193eb133044e9fb07e39b7740',old='fe96d8e4-e5c7-47d9-a22c-1b66e1a0e422',source='06d3887fc6c6199d7370563ebe07d3c7a96d0f60';
const token=process.env.CLOUDFLARE_API_TOKEN;
assert.ok(token&&process.env.CLOUDFLARE_ACCOUNT_ID===account,'Wrong build account or missing credential');
const root='https://api.cloudflare.com/client/v4/accounts/'+account+'/workers',worker=root+'/scripts/ai-command-center',versions=root+'/workers/ai-command-center/versions/';
const sha=b=>createHash('sha256').update(b).digest('hex');
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
// Build checkout is shallow. The exact commit is pinned by the build trigger;
// compare the candidate tree outside the runner and validate critical blobs here.
for(const [p,blob] of [["src/index.js","d6bc7b6faa9d0bdf5f7ad29ead262a8eded148c4"],["src/core/compact-release-config.js","b55c3f43357914a33108460a7b67da800c23194b"],["tests/compact-release-config.test.js","adad44dc227491ab6cc823fd34e8f8686d1b22dd"],["wrangler.jsonc","253802625abc462e3526ecb60d0c7770952b40fa"],["package-lock.json","6394159169c58f350013a4ad610532ee4dd21e2f"],["staging/core-chat-workspace-memory.sql","50a4bb7f0d410e37fd93ae28a745f980fceb9c7a"],["staging/core-studio-cleanup-queue.sql","c0c8a2915de63874a73fed3f2531c6f804ad76a9"]]) assert.equal(git('rev-parse','HEAD:'+p),blob,p);
assert.equal(git('rev-parse','HEAD:src/core/compact-release-config.js'),'b55c3f43357914a33108460a7b67da800c23194b');
assert.equal(sha(fs.readFileSync('public/workspace.css')),'3e838259f47f7e1a4c69ac0d5938591c41395b03025164307057e89eb63a1b62');
assert.equal(sha(fs.readFileSync('public/index.html')),'cedaf8aa78c027927de35814f2a607d85955c63722363f3027bf592afa9d664a');
const controlled=[...PHASE_ONE_FLAGS,MEMORY_FLAG,...SAFETY_FLAGS,...DEFERRED_FLAGS,'DANA_COMMERCIAL_MODE'];
async function api(url,method='GET',body){
 const headers={Authorization:'Bearer '+token};if(body){headers['Content-Type']='application/json';body=JSON.stringify(body);}
 const r=await fetch(url,{method,headers,body,redirect:'error',signal:AbortSignal.timeout(45000)});
 if(!r.ok)throw Error('Management request '+method+' HTTP '+r.status);
 const j=await r.json();if(!j.success)throw Error('Management request rejected');return j.result;
}
async function guard(){const d=await api(worker+'/deployments');const v=d.deployments?.[0]?.versions;assert.ok(v?.length===1&&v[0].version_id===old&&v[0].percentage===100,'Production drift');const l=await api(versions+'latest');assert.equal(l.id,old,'Latest version changed');return l;}
const before=await guard();
assert.equal(before.number,747);assert.equal(before.bindings.length,68);assert.equal(before.bindings.filter(x=>x.type==='secret_text').length,14);
assert.equal(before.bindings.find(x=>x.name==='DB')?.id??before.bindings.find(x=>x.name==='DB')?.database_id,'d71231a9-9a04-471c-b904-d1bc843940aa');
assert.equal(before.bindings.find(x=>x.name==='BOR_CORE_RELEASE_CONFIG')?.text,INITIAL_COMPACT_RELEASE_CONFIG);
assert.ok(!before.bindings.some(x=>x.name===CLEANUP_SCHEMA_BINDING||controlled.includes(x.name)),'Unexpected direct flag or latch');
assert.deepEqual([...before.compatibility_flags].sort(),['enable_request_signal','fetch_redirect_error']);
const env=Object.fromEntries(before.bindings.filter(x=>x.type==='plain_text').map(x=>[x.name,x.text]));env[CLEANUP_SCHEMA_BINDING]=CLEANUP_SCHEMA_VERSION;
const resolved=resolveCompactReleaseEnv(env);
for(const k of [...PHASE_ONE_FLAGS,MEMORY_FLAG,...DEFERRED_FLAGS])assert.equal(resolved[k],'false',k);
for(const k of SAFETY_FLAGS)assert.equal(resolved[k],'true',k);
assert.equal(resolved.DANA_COMMERCIAL_MODE,'disabled');
const cfg=JSON.parse(fs.readFileSync('wrangler.jsonc','utf8'));
assert.equal(cfg.name,'ai-command-center');assert.equal(cfg.main,'src/index.js');
cfg.compatibility_date=before.compatibility_date;cfg.compatibility_flags=before.compatibility_flags;
const generated='wrangler.v747-transition.generated.jsonc';
fs.writeFileSync(generated,JSON.stringify(cfg,null,2)+'\n',{mode:0o600});
// Dry run only. This builds from repository source with production compatibility flags.
execFileSync('npx',['--yes','wrangler@4.165.0','deploy','--dry-run','--outdir','.bor-v747-transition-build','--config',generated],{stdio:'inherit'});
const bundle=fs.readFileSync('.bor-v747-transition-build/index.js');
assert.ok(bundle.length>500000&&bundle.length<3000000,'Unexpected bundle size');
assert.ok(bundle.includes(Buffer.from('memory-studio-v1')),'Cleanup latch missing from bundle');
console.log('Production-compatibility bundle SHA256 '+sha(bundle));
await guard();
// The existing production asset manifest and all binding secrets are inherited unchanged.
// A new version is NEVER promoted by this script.
const result=await api(versions+'latest?deploy=false','PATCH',{
 modules:[{name:'index.js',content_type:'application/javascript+module',content_base64:bundle.toString('base64')}],
 env:{[CLEANUP_SCHEMA_BINDING]:{type:'plain_text',text:CLEANUP_SCHEMA_VERSION}},
 annotations:{'workers/commit_sha':source,'workers/message':'Inactive BOR Core transition: paired schema required before deployment; all new features and commercial mode off'}
});
assert.ok(result.id&&result.id!==old);
console.log('Inactive production transition candidate '+result.id);
const after=await api(versions+result.id+'?include=modules');
const norm=x=>Array.isArray(x)?x.map(norm):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,norm(x[k])])):x;
const same=(a,b,label)=>{if(JSON.stringify(norm(a))!==JSON.stringify(norm(b)))throw Error(label+' mismatch');};
const order=x=>[...x].sort((a,b)=>a.name.localeCompare(b.name));
same(order(before.bindings),order(after.bindings.filter(x=>x.name!==CLEANUP_SCHEMA_BINDING)),'Existing bindings');
assert.equal(after.bindings.length,69);assert.equal(after.bindings.find(x=>x.name===CLEANUP_SCHEMA_BINDING)?.text,CLEANUP_SCHEMA_VERSION);
same(before.assets?.config,after.assets?.config,'Asset routing');same(before.compatibility_flags,after.compatibility_flags,'Runtime flags');same(before.compatibility_date,after.compatibility_date,'Runtime date');same(before.usage_model,after.usage_model,'Usage model');
assert.equal(after.modules?.length,1);assert.equal(after.modules[0].name,'index.js');assert.equal(sha(Buffer.from(after.modules[0].content_base64,'base64')),sha(bundle));
const d=await api(worker+'/deployments');assert.equal(d.deployments[0].versions[0].version_id,old);
console.log('PASS inactive candidate; exact built module and existing 68 bindings preserved; latch only. NO migration or deployment.');
