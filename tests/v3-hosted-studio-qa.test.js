import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const script=readFileSync(new URL('../public/qa-studio-write.js',import.meta.url),'utf8');
function boot(origin,fetch){
 const nodes=Object.fromEntries(['run','copy','state','result'].map(k=>[k,{disabled:false,textContent:'',listeners:{},addEventListener(n,f){this.listeners[n]=f;}}]));
 runInNewContext(script,{location:{origin},document:{getElementById:id=>nodes[id]},fetch,performance:{now:()=>1},AbortSignal,TextEncoder,crypto:globalThis.crypto,navigator:{}});
 return nodes;
}
test('QA does not run automatically or on other origins',async()=>{
 let calls=0;const request=async()=>{calls++;throw Error('unexpected');};
 const prod=boot('https://app.getborai.com',request);
 assert.equal(prod.run.disabled,true);await prod.run.listeners.click();assert.equal(calls,0);
 const stage=boot('https://v3-staging.getborai.com',request);assert.equal(calls,0);
 await stage.run.listeners.click();assert.equal(calls,1);
 assert.equal(JSON.parse(stage.result.textContent).allPassed,false);
});
test('QA stops before writes when fixture preflight fails',async()=>{
 const calls=[];const nodes=boot('https://v3-staging.getborai.com',async(path,opt)=>{calls.push({path,method:opt.method});return {status:404,json:async()=>({error:'not found'})};});
 await nodes.run.listeners.click();
 assert.equal(calls.length,1);assert.equal(calls[0].method,'GET');assert.match(calls[0].path,/synthetic-v14-research/);
 assert.equal(JSON.parse(nodes.result.textContent).allPassed,false);
});
test('QA stops after first failed write; no automatic retry',async()=>{
 const calls=[];const nodes=boot('https://v3-staging.getborai.com',async(path,opt)=>{
 calls.push({path,method:opt.method});return calls.length===1?{status:200,json:async()=>({version:1,inspectionAvailable:true,reportStoreAvailable:true,reportAvailable:true,evidence:{provider:'tavily',status:'partial',sources:[{sourceId:1,coverage:'citation_only'}]}})}:{status:503,json:async()=>({error:'failure'})};
 });
 await nodes.run.listeners.click();assert.deepEqual(calls.map(x=>x.method),['GET','POST']);assert.equal(JSON.parse(nodes.result.textContent).allPassed,false);
});
