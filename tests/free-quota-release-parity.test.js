import test from 'node:test';
import assert from 'node:assert/strict';
import { assertFreeQuotaReleaseParity } from '../scripts/free-quota-release-parity.mjs';
import { FREE_QUOTA_BINDING, FREE_QUOTA_VERSION, FREE_QUOTA_VALUES } from '../src/core/compact-release-config.js';
const wrap=bindings=>({resources:{bindings}});
const quotas=()=>Object.entries(FREE_QUOTA_VALUES).map(([name,text])=>({type:'plain_text',name,text}));
const retained=()=>[
 {type:'secret_text',name:'SYNTHETIC_SECRET'},
 {type:'d1',name:'DB',id:'fixture-d1'},
 {type:'r2_bucket',name:'IMAGE_FILES',bucket_name:'fixture'},
 {type:'queue',name:'IMAGE_QUEUE',queue_name:'fixture'},
 {type:'plain_text',name:'BOR_IMAGES_ENABLED',text:'false'},
 ...Array.from({length:49},(_,i)=>({type:'plain_text',name:'FIXTURE_'+i,text:'0'}))
];
const profile=()=>({type:'plain_text',name:FREE_QUOTA_BINDING,text:FREE_QUOTA_VERSION});
const pair=()=>[wrap([...retained(),...quotas()]),wrap([...retained(),profile()])];
test('exact migration retains all bindings and frees 12 counted variables',()=>{
 const [a,b]=pair();assert.deepEqual(assertFreeQuotaReleaseParity(a,b),{before:64,after:52,freed:12,remaining:12});
});
test('changed or missing active quota and mixed or unknown profile rejected',()=>{
 for(const change of [
 (a,b)=>{a.resources.bindings.at(-1).text='999';},
 (a,b)=>{a.resources.bindings.pop();},
 (a,b)=>{b.resources.bindings.push(quotas()[0]);},
 (a,b)=>{b.resources.bindings.at(-1).text='unknown';},
 (a,b)=>{b.resources.bindings.push(profile());},
 (a,b)=>{b.resources.bindings.at(-1).type='secret_text';}
 ]){const [a,b]=pair();change(a,b);assert.throws(()=>assertFreeQuotaReleaseParity(a,b),/Quota migration/);}
});
test('unrelated binding changes, removed secret and added flag rejected',()=>{
 for(const change of [
 b=>{b.resources.bindings[1].id='different';},
 b=>{b.resources.bindings.splice(0,1);},
 b=>{b.resources.bindings[4].text='true';},
 b=>{b.resources.bindings.push({type:'plain_text',name:'DANA_COMMERCIAL_CHECKOUT_ENABLED',text:'true'});}
 ]){const [a,b]=pair();change(b);assert.throws(()=>assertFreeQuotaReleaseParity(a,b),/parity failed/);}
});
