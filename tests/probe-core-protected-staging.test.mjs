import test from 'node:test';
import assert from 'node:assert/strict';
import {probeCoreProtectedStaging} from '../scripts/probe-core-protected-staging.mjs';
const tenant='example-team.cloudflareaccess.com',host='v3-staging.getborai.com';
const location=`https://${tenant}/cdn-cgi/access/login/${host}?secret=synthetic-token`;
const reply=(status,loc=location)=>new Response(null,{status,headers:{location:loc}});
test('three fixed HEAD requests omit credentials and never follow redirect',async()=>{
 const calls=[];const out=await probeCoreProtectedStaging(tenant,{request:async(url,opts)=>{calls.push([url,opts]);return reply(302);}});
 assert.equal(out.pass,true);assert.deepEqual(calls.map(c=>c[0]),[`https://${host}/`,`https://${host}/api/health`,`https://${host}/api/core/tasks`]);
 for(const [,o] of calls){assert.equal(o.method,'HEAD');assert.equal(o.redirect,'manual');assert.equal(o.credentials,'omit');assert.equal(o.cache,'no-store');assert.ok(o.signal instanceof AbortSignal);assert.equal(o.headers,undefined);}
 assert.doesNotMatch(JSON.stringify(out),/synthetic-token|secret=/);
});
test('unexpected success and generic denial fail closed',async()=>{for(const status of [200,401,403,404,500]){const out=await probeCoreProtectedStaging(tenant,{request:async()=>reply(status)});assert.equal(out.pass,false);assert.ok(out.results.every(r=>r.result==='unexpected_response'));}});
test('wrong tenant, path, scheme, port and userinfo rejected',async()=>{for(const loc of [location.replace(tenant,'other.cloudflareaccess.com'),location.replace(host,'other.example'),location.replace('https:','http:'),location.replace(tenant,tenant+':444'),location.replace(tenant,'someone@'+tenant),'/cdn-cgi/access/login/'+host,`https://${tenant}.evil.example/cdn-cgi/access/login/${host}`]){assert.equal((await probeCoreProtectedStaging(tenant,{request:async()=>reply(302,loc)})).pass,false);}});
test('network failure is not denial and no exception details leak',async()=>{const out=await probeCoreProtectedStaging(tenant,{request:async()=>{throw Error('sensitive detail');}});assert.equal(out.pass,false);assert.ok(out.results.every(r=>r.status===null&&r.result==='probe_failed'));assert.doesNotMatch(JSON.stringify(out),/sensitive detail/);});
test('tenant input constrained before any requests',async()=>{let calls=0;for(const t of ['',null,'https://'+tenant,tenant+'/path',tenant+'.evil.example','bad-.cloudflareaccess.com'])await assert.rejects(probeCoreProtectedStaging(t,{request:async()=>{calls++;return reply(302);}}),/invalid_access_tenant/);assert.equal(calls,0);});
test('one unexpected route prevents overall pass',async()=>{let calls=0;const out=await probeCoreProtectedStaging(tenant,{request:async()=>reply(++calls===2?200:302)});assert.equal(out.pass,false);assert.equal(calls,3);assert.equal(out.results[1].path,'/api/health');});
