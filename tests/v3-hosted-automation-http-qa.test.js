import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const script=readFileSync(new URL('../public/qa-automation-http.js',import.meta.url),'utf8');
function boot(origin,fetch){
 const nodes=Object.fromEntries(['run','copy','state','result'].map(k=>[k,{disabled:false,textContent:'',listeners:{},addEventListener(n,f){this.listeners[n]=f;}}]));
 runInNewContext(script,{location:{origin},document:{getElementById:id=>nodes[id]},fetch,performance:{now:()=>1},AbortSignal,navigator:{}});
 return nodes;
}
test('Automation QA only runs after explicit owner click at staging origin',async()=>{
 let calls=0;const fetch=async()=>{calls++;throw Error('unexpected');};
 const prod=boot('https://app.getborai.com',fetch);assert.equal(prod.run.disabled,true);await prod.run.listeners.click();assert.equal(calls,0);
 const stage=boot('https://v3-staging.getborai.com',fetch);assert.equal(calls,0);await stage.run.listeners.click();assert.equal(calls,1);
});
test('Automation QA refuses missing or previously used synthetic fixture',async()=>{
 const calls=[];const nodes=boot('https://v3-staging.getborai.com',async(path,opt)=>{calls.push(opt.method);return {status:200,json:async()=>({version:1,workspaces:[{id:'synthetic-v14-journal',title:'[SYNTHETIC QA] Journal'}],schedules:[{scheduleId:'synthetic-http-qa'}],truncated:false})};});
 await nodes.run.listeners.click();assert.deepEqual(calls,['GET']);assert.equal(JSON.parse(nodes.result.textContent).allPassed,false);
});
test('Automation QA explicitly confirms zero-cost proposal, rejects changed intent/replay, then revokes',async()=>{
 const calls=[],ref='consent:11111111-1111-4111-8111-111111111111';
 const nodes=boot('https://v3-staging.getborai.com',async(path,opt)=>{
 const x=opt.body?JSON.parse(opt.body):null;calls.push({path,method:opt.method,x});
 const list=(schedules)=>({version:1,workspaces:[{id:'synthetic-v14-journal',title:'[SYNTHETIC QA] Journal'}],schedules,truncated:false});
 const schedule=status=>({workspaceId:'synthetic-v14-journal',scheduleId:'synthetic-http-qa',status,consentVersion:1,latestReview:null});
 const responses=[()=>[200,list([])],()=>[200,{version:1,result:{...x,consentRef:ref,taskAction:'automations.review_due',maxCostMicroUsd:0}}],()=>[409,{error:'changed'}],()=>[200,{version:1,result:{consentVersion:1,scheduleId:'synthetic-http-qa',consentRef:ref}}],()=>[409,{error:'replay'}],()=>[200,list([schedule('active')])],()=>[200,{version:1,result:{revoked:true,task:null}}],()=>[200,list([schedule('revoked')])]];
 const [status,value]=responses[calls.length-1]();return {status,json:async()=>value};
 });
 await nodes.run.listeners.click();assert.equal(calls.length,8);assert.equal(calls[2].x.intervalSeconds,120);assert.equal(calls[3].x.intervalSeconds,60);assert.deepEqual(calls[4].x,calls[3].x);assert.equal(calls[6].path,'/api/core/automations/revoke');assert.equal(JSON.parse(nodes.result.textContent).allPassed,true);assert.doesNotMatch(nodes.result.textContent,/consent:|synthetic-http-qa/);
});
