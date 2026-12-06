import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../public/qa-scheduler-manual.js',import.meta.url),'utf8');
const ws='synthetic-v14-journal',sid='synthetic-scheduler-qa',tid='automation:'+'a'.repeat(64),origin='https://v3-staging.getborai.com';
const row={workspaceId:ws,workspaceTitle:'[SYNTHETIC QA] Journal',scheduleId:sid,status:'active',consentVersion:1,intervalSeconds:60,nextDue:950,expiresAt:1500,latestReview:null};
const list=(schedules=[])=>({version:1,workspaces:[{id:ws,title:'[SYNTHETIC QA] Journal'}],schedules,truncated:false,workspacesTruncated:false});
for(const kind of ['fresh','resume','expired','foreign','other','late','cap','production'])test('browser scheduler QA: '+kind,async()=>{
 let clock=1000,calls=[],listeners={},intent=null,ticks=0,listCount=0;
 const nodes=Object.fromEntries(['prepare','run','copy','state','result'].map(id=>[id,{disabled:id==='run'||id==='copy',textContent:'',addEventListener:(event,fn)=>listeners[id]=fn}]));
 const date=class extends Date{static now(){return clock*1000;}};
 const fakeFetch=async(path,opts)=>{
  const action=path.split('/').pop();calls.push(action);let j,status=200;
  switch(action){
   case 'list':
    listCount++;
    if(listCount===1){
     if(kind==='fresh')j=list();
     else if(kind==='expired')j=list([{...row,status:'expired'}]);
     else if(kind==='foreign')j=list([{...row,workspaceId:'foreign'}]);
     else if(kind==='other')j=list([row,{...row,scheduleId:'other',status:'expired'}]);
     else j=list([row]);
    }else j=list([{...row,status:listCount===3?'revoked':'active',latestReview:{taskId:tid,status:listCount===3?'succeeded':'pending',dueAt:kind==='fresh'?intent.firstDue:row.nextDue}}]);break;
   case 'prepare':intent=JSON.parse(opts.body);j={result:{...intent,consentRef:'consent:mock',taskAction:'automations.review_due',maxCostMicroUsd:0}};break;
   case 'confirm':j={result:{consentVersion:1,scheduleId:sid,consentRef:'consent:mock'}};break;
   case 'qa-scheduler':ticks++;if(ticks===3){status=409;j={error:'denied'};}else j={generation:ticks,result:{status:'completed',created:ticks===1?1:0,unconfirmed:0},d1Statements:kind==='cap'?41:25};break;
   case 'acknowledge':assert.equal(JSON.parse(opts.body).expectedDue,kind==='fresh'?intent.firstDue:row.nextDue);j={result:{taskId:tid,status:'succeeded'}};break;
   case 'revoke':j={result:{revoked:true}};break;
   default:throw Error('unexpected '+action);
  }
  return {status,json:async()=>j};
 };
 new Function('document','location','fetch','performance','navigator','Date','AbortSignal',source)({getElementById:id=>nodes[id]},{origin:kind==='production'?'https://app.getborai.com':origin},fakeFetch,{now:()=>1},{clipboard:{writeText:async()=>{}}},date,{timeout:()=>null});
 await listeners.prepare();
 if(kind==='production'){assert.equal(calls.length,0);return;}
 if(['expired','foreign','other'].includes(kind)){const r=JSON.parse(nodes.result.textContent);assert.equal(r.allPassed,false);assert.deepEqual(calls,['list']);assert.ok(r.records[0].reason);return;}
 if(kind==='fresh'){await listeners.run();assert.equal(calls.length,3);clock=intent.firstDue;}
 if(kind==='late'){clock=1490;await listeners.run();assert.deepEqual(calls,['list']);assert.ok(nodes.run.disabled);return;}
 await listeners.run();
 const r=JSON.parse(nodes.result.textContent);
 if(kind==='cap'){assert.equal(r.allPassed,false);assert.deepEqual(calls,['list','qa-scheduler']);return;}
 assert.equal(r.allPassed,true);assert.equal(r.records.length,kind==='fresh'?10:8);
 assert.equal(calls.includes('prepare'),kind==='fresh');assert.equal(calls.includes('confirm'),kind==='fresh');
 assert.equal(ticks,3);
 assert.equal(r.scope,kind==='fresh'?'owner-browser-synthetic-scheduler-manual-only':'owner-browser-synthetic-scheduler-manual-resume-only');
});
