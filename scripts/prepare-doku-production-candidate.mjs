import fs from 'node:fs';
import assert from 'node:assert/strict';
import {buildActiveProductionWranglerConfig} from './build-active-production-config.mjs';
import {DOKU_PROFILE_BINDING,DOKU_PROFILE_SEARCH_KEYS,resolveDokuProductionProfile} from '../src/doku-production-profile.js';
import {DOKU_PRODUCTION_LEDGER_ID} from '../src/doku-production-runtime.js';
const secrets=['DOKU_PRODUCTION_CLIENT_ID','DOKU_PRODUCTION_SECRET_KEY'];
const addedResources=['BOR_DOKU_PRODUCTION_DB','BOR_CHECKOUT_LIMITER'];
const compactKeys=new Set(DOKU_PROFILE_SEARCH_KEYS);
const cfgFile='wrangler.doku-production-candidate.generated.jsonc';
const snapshotFile=process.env.RUNNER_TEMP+'/doku-prod-active.json';
const account=process.env.CLOUDFLARE_ACCOUNT_ID;
const token=process.env.CLOUDFLARE_API_TOKEN;
assert.match(account||'',/^[a-f0-9]{32}$/i);assert.ok(token);
const base='https://api.cloudflare.com/client/v4/accounts/'+account+'/workers/scripts/ai-command-center';
async function get(path){
 const r=await fetch(base+path,{headers:{Authorization:'Bearer '+token}});
 if(!r.ok)throw Error('Worker metadata HTTP '+r.status);
 const j=await r.json();
 if(!j.success)throw Error('Worker metadata failed');return j.result;
}
async function snapshot(){
 const deployment=(await get('/deployments?per_page=1')).deployments?.[0];
 assert.equal(deployment?.versions?.length,1);
 assert.equal(deployment.versions[0].percentage,100);
 const version=await get('/versions/'+encodeURIComponent(deployment.versions[0].version_id));
 const [subdomain,schedules]=await Promise.all([get('/subdomain'),get('/schedules')]);
 return {deployment,version,subdomain,schedules};
}
const action=process.argv[2];
if(action==='prepare'){
 const active=await snapshot();
 const source=JSON.parse(fs.readFileSync('wrangler.jsonc','utf8'));
 const {config}=buildActiveProductionWranglerConfig(source,active,{preserveReader:true});
 // Every original nonsecret value is preserved semantically. Four physical
 // search vars become one explicit, allowlisted production profile.
 const search=Object.fromEntries(DOKU_PROFILE_SEARCH_KEYS.map(k=>[k,config.vars[k]]));
 for(const k of DOKU_PROFILE_SEARCH_KEYS){assert.equal(typeof search[k],'string');delete config.vars[k];}
 assert.ok(!config.vars[DOKU_PROFILE_BINDING]);
 config.vars[DOKU_PROFILE_BINDING]=JSON.stringify({version:1,search,checkout:'canary'});
 const resolved=resolveDokuProductionProfile(config.vars);
 for(const k of DOKU_PROFILE_SEARCH_KEYS)assert.equal(resolved[k],search[k]);
 for(const b of active.version.resources.bindings)if(b.type==='plain_text')assert.equal(resolved[b.name],b.text);
 assert.ok(!secrets.some(k=>config.secrets.required.includes(k)));
 config.secrets.required=[...config.secrets.required,...secrets].sort();
 config.d1_databases.push({binding:'BOR_DOKU_PRODUCTION_DB',database_id:DOKU_PRODUCTION_LEDGER_ID});
 config.ratelimits.push({name:'BOR_CHECKOUT_LIMITER',namespace_id:'947231855',simple:{limit:5,period:60}});
 // Explicit complete snapshot replaces plaintext vars, but Wrangler inherits
 // omitted preexisting secret values. No secret value is read or written here.
 config.keep_vars=false;
 assert.ok(Object.keys(config.vars).length+config.secrets.required.length<=64);
 fs.writeFileSync(snapshotFile,JSON.stringify(active),{mode:0o600});
 fs.writeFileSync(cfgFile,JSON.stringify(config,null,2),{mode:0o600});
 console.log('Candidate config fits Free plan; existing text values preserved; checkout owner-only. No active deployment change.');
}else if(action==='verify'){
 const prior=JSON.parse(fs.readFileSync(snapshotFile,'utf8'));
 const live=await snapshot();
 assert.deepEqual(live.deployment.versions,prior.deployment.versions,'active traffic changed');
 assert.deepEqual(live.schedules,prior.schedules,'cron settings changed');
 const id=process.argv[3];assert.match(id||'',/^[a-f0-9-]{36}$/i);
 const candidate=await get('/versions/'+encodeURIComponent(id));
 const old=new Map(prior.version.resources.bindings.map(b=>[b.name,b]));
 const next=new Map(candidate.resources.bindings.map(b=>[b.name,b]));
 const cfg=JSON.parse(fs.readFileSync(cfgFile,'utf8'));
 assert.equal(next.get(DOKU_PROFILE_BINDING)?.text,cfg.vars[DOKU_PROFILE_BINDING]);
 for(const [name,b] of old){
  if(compactKeys.has(name)){assert.ok(!next.has(name),'old physical flag unexpectedly retained');continue;}
  const n=next.get(name);assert.ok(n,'missing binding '+name);assert.equal(n.type,b.type);
  if(b.type==='plain_text')assert.equal(n.text,b.text,'text binding changed '+name);
  else if(b.type!=='secret_text')assert.deepEqual(n,b,'resource binding changed '+name);
 }
 for(const name of next.keys())assert.ok(old.has(name)||[...secrets,...addedResources,DOKU_PROFILE_BINDING].includes(name),'unexpected binding '+name);
 for(const name of secrets)assert.equal(next.get(name)?.type,'secret_text');
 assert.equal(next.get('BOR_DOKU_PRODUCTION_DB')?.database_id,DOKU_PRODUCTION_LEDGER_ID);
 assert.equal(String(next.get('BOR_CHECKOUT_LIMITER')?.namespace_id),'947231855');
 assert.deepEqual(next.get('BOR_CHECKOUT_LIMITER')?.simple,{limit:5,period:60});
 assert.deepEqual(candidate.resources.script_runtime,prior.version.resources.script_runtime,'runtime config changed');
 assert.ok([...next.values()].filter(b=>['plain_text','secret_text'].includes(b.type)).length<=64);
 console.log('Inactive candidate '+id+' attested. Active Worker and schedules unchanged.');
}else throw Error('Unknown action');
