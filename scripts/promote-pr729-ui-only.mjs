// Promote only the reviewed UI asset update; automatically restore v746 on failed live smoke.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
const account='1698b70193eb133044e9fb07e39b7740',old='9ceb371f-77af-4b0c-b746-3cf5785de437',next='fe96d8e4-e5c7-47d9-a22c-1b66e1a0e422',source='21bd866dbc669791bc56b86b8056b2baa2863ba5';
const token=process.env.CLOUDFLARE_API_TOKEN;
assert.ok(token&&process.env.CLOUDFLARE_ACCOUNT_ID===account,'Build credential/account mismatch');
const root='https://api.cloudflare.com/client/v4/accounts/'+account+'/workers',worker=root+'/scripts/ai-command-center',versions=root+'/workers/ai-command-center/versions/';
const digest=b=>createHash('sha256').update(b).digest('hex');
assert.equal(digest(fs.readFileSync('public/workspace.css')),'3e838259f47f7e1a4c69ac0d5938591c41395b03025164307057e89eb63a1b62');
assert.equal(digest(fs.readFileSync('public/index.html')),'cedaf8aa78c027927de35814f2a607d85955c63722363f3027bf592afa9d664a');
async function api(url,method='GET',body){
 const headers={Authorization:'Bearer '+token};if(body){headers['Content-Type']='application/json';body=JSON.stringify(body);}
 const r=await fetch(url,{method,headers,body,redirect:'error',signal:AbortSignal.timeout(20000)});
 if(!r.ok)throw Error('Management request failed: '+method+' HTTP '+r.status);
 const j=await r.json();if(!j.success)throw Error('Management request rejected');return j.result;
}
async function active(){const d=await api(worker+'/deployments');const v=d.deployments?.[0]?.versions;assert.ok(v?.length===1&&v[0].percentage===100,'Expected one active version');return v[0].version_id;}
async function requireActive(id){assert.equal(await active(),id,'Active version drift');}
async function get(route){const r=await fetch('https://app.getborai.com'+route,{redirect:'error',headers:{'Cache-Control':'no-cache, no-store, max-age=0','Pragma':'no-cache','Accept-Encoding':'identity'},signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error('Public smoke '+route.split('?')[0]+' HTTP '+r.status);return r;}
async function health(){const h=await (await get('/api/health?deep=1')).json();assert.ok(h.ok===true&&h.checks?.database===true&&h.checks?.aiBinding===true,'Health checks failed');}
const norm=x=>Array.isArray(x)?x.map(norm):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,norm(x[k])])):x;
const same=(x,y,label)=>{if(JSON.stringify(norm(x))!==JSON.stringify(norm(y)))throw Error(label+' mismatch');};
const sorted=x=>[...x].sort((a,b)=>a.name.localeCompare(b.name));
await requireActive(old);assert.equal((await api(versions+'latest')).id,next);
const [a,b]=await Promise.all([api(versions+old+'?include=modules'),api(versions+next+'?include=modules')]);
assert.equal(a.number,746);assert.equal(b.number,747);assert.equal(b.annotations?.['workers/commit_sha'],source);
assert.ok(a.modules?.length&&b.modules?.length);same(sorted(a.modules),sorted(b.modules),'Backend code');same(sorted(a.bindings),sorted(b.bindings),'Bindings');same(a.assets.config,b.assets.config,'Asset routing');same(a.compatibility_flags,b.compatibility_flags,'Compatibility flags');same(a.compatibility_date,b.compatibility_date,'Compatibility date');same(a.usage_model,b.usage_model,'Usage model');
assert.equal(b.bindings.length,68);assert.equal(b.bindings.filter(x=>x.type==='secret_text').length,14);
assert.equal(b.bindings.find(x=>x.name==='BOR_CORE_RELEASE_CONFIG')?.text,'{"version":1,"enabled":[]}');
const sub=await api(worker+'/subdomain');assert.equal(sub.previews_enabled,false,'Preview setting drift');
await health();console.log('PASS baseline production health and exact candidate parity');
const promote=async(id,msg)=>api(worker+'/deployments','POST',{strategy:'percentage',versions:[{version_id:id,percentage:100}],annotations:{'workers/message':msg}});
await requireActive(old);assert.equal((await api(versions+'latest')).id,next);
try{
 await promote(next,'PR729 UI-only release; exact v746 backend and binding parity');
 await requireActive(next);
 // Earlier smoke saw the exact prior CSS digest. Allow bounded propagation only for that known old asset.
 const oldCSS='d1aeaeebe6c85eb568e58afd15ab4615e26ab758f4b0eab1aced779fe9a1f7de';
 const expected=digest(fs.readFileSync('public/workspace.css'));
 const layout=html=>html.includes('id="chatForm"')&&html.includes('class="suggestions unified-starters"')&&html.indexOf('class="suggestions unified-starters"')<html.indexOf('id="chatForm"')&&html.includes('id="attachmentMenu"')&&html.includes('id="modelPicker"');
 let matched=false;
 for(let attempt=1;attempt<=5;attempt++){
   await requireActive(next);
   const query='?ui729='+source+'&probe='+randomUUID();
   const response=await get('/workspace.css'+query);
   const actual=digest(Buffer.from(await response.arrayBuffer()));
   console.log('CSS probe '+attempt+' digest '+actual+' cache '+(response.headers.get('cf-cache-status')||'none')+' age '+(response.headers.get('age')||'none'));
   assert.ok(actual===expected||actual===oldCSS,'Unexpected CSS bytes');
   if(actual===expected){
     const html=await (await get('/'+query)).text();
     if(layout(html)){matched=true;break;}
     console.log('HTML not yet propagated; waiting for exact layout');
   }
   if(attempt<5)await sleep(3000);
 }
 assert.ok(matched,'UI assets not propagated after bounded smoke; rollback required');
 // Verify canonical browser URL as well, not just a cache-busted probe.
 const canonical=await get('/workspace.css');
 assert.equal(digest(Buffer.from(await canonical.arrayBuffer())),expected,'Canonical CSS hash mismatch');
 assert.ok(layout(await (await get('/')).text()),'Canonical HTML layout mismatch');
 await health();await requireActive(next);
 console.log('PASS PR729 UI-only live at 100%; CSS hash, HTML layout, deep health. Production v747.');
}catch(e){
 const current=await active();
 if(current===next){await promote(old,'Automatic rollback: PR729 UI-only smoke failed');await requireActive(old);console.log('Rolled back to v746');}
 else if(current!==old){throw Error('Concurrent deployment detected; automatic rollback not safe');}
 throw e;
}
