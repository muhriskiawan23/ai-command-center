import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../public/qa-scheduler-manual.js',import.meta.url),'utf8');
const ws='synthetic-v14-journal',sid='synthetic-scheduler-qa',tid='automation:'+'a'.repeat(64),origin='https://v3-staging.getborai.com';
const row={workspaceId:ws,workspaceTitle:'[SYNTHETIC QA] Journal',scheduleId:sid,status:'active',consentVersion:1,intervalSeconds:60,nextDue:950,expiresAt:1500,latestReview:null};
const list=(schedules=[])=>({version:1,workspaces:[{id:ws,title:'[SYNTHETIC QA] Journal'}],schedules,truncated:false,workspacesTruncated:false});
for(const kind of ['fresh','resume','resume_v2','expired','revoked','declined','expired_v2','foreign','other','late','cap','production','wrong_version','renew_conflict','null_budget','negative_budget','generic_409','wrong_limit'])test('browser scheduler QA: '+kind,async()=>{
 let clock=1000,calls=[],listeners={},intent=null,ticks=0,listCount=0; const renew=['expired','revoked','declined','renew_conflict'].includes(kind),v=renew||['resume_v2','expired_v2'].includes(kind)?2:1;
 const nodes=Object.fromEntries(['prepare','run','copy','state','result'].map(id=>[id,{disabled:id==='run'||id==='copy',textContent:'',addEventListener:(event,fn)=>listeners[id]=fn}]));
 const date=class extends Date{static now(){return clock*1000;}};
 const fakeFetch=async(path,opts)=>{
  const action=path.split('/').pop();calls.push(action);let j,status=200;
  switch(action){
   case 'list':
    listCount++;
    if(listCount===1){
     if(kind==='fresh')j=list();
     else if(['expired','declined','renew_conflict','expired_v2'].includes(kind))j=list([{...row,consentVersion:kind==='expired_v2'?2:1,status:'expired',expiresAt:999}]);
     else if(kind==='revoked')j=list([{...row,status:'revoked'}]);
     else if(kind==='resume_v2')j=list([{...row,consentVersion:2}]);
     else if(kind==='foreign')j=list([{...row,workspaceId:'foreign'}]);
     else if(kind==='other')j=list([row,{...row,scheduleId:'other',status:'expired'}]);
     else j=list([row]);
    }else j=list([{...row,consentVersion:v,status:listCount===3?'revoked':'active',latestReview:{taskId:tid,status:listCount===3?'succeeded':'pending',dueAt:intent?intent.firstDue:row.nextDue}}]);break;
   case 'prepare':intent=JSON.parse(opts.body);assert.equal(intent.expectedVersion,v-1);j={result:{...intent,consentRef:'consent:mock',taskAction:'automations.review_due',maxCostMicroUsd:0}};break;
   case 'confirm':j={result:{consentVersion:v,scheduleId:sid,consentRef:'consent:mock'}};break;
   case 'qa-scheduler':ticks++;if(ticks===3){status=409;j={error:'denied',code:kind==='generic_409'?'fixture_conflict':'qa_generation_limit',generation:2,consentVersion:v,d1Statements:3,limit:40};}else j={generation:ticks,consentVersion:kind==='wrong_version'?2:v,result:{status:'completed',created:ticks===1?1:0,unconfirmed:0},d1Statements:kind==='cap'?41:kind==='null_budget'?null:kind==='negative_budget'?-1:25,limit:kind==='wrong_limit'?50:40};break;
   case 'acknowledge':assert.equal(JSON.parse(opts.body).expectedVersion,v);assert.equal(JSON.parse(opts.body).expectedDue,intent?intent.firstDue:row.nextDue);j={result:{taskId:tid,status:'succeeded'}};break;
   case 'revoke':{const version=JSON.parse(opts.body).expectedVersion;assert.equal(version,ticks===0?1:v);j={result:{revoked:true,task:kind==='renew_conflict'?{status:'cancelled'}:null}};break;}
   default:throw Error('unexpected '+action);
  }
  return {status,json:async()=>j};
 };
 new Function('document','location','fetch','performance','navigator','Date','AbortSignal','window',source)({getElementById:id=>nodes[id]},{origin:kind==='production'?'https://app.getborai.com':origin},fakeFetch,{now:()=>1},{clipboard:{writeText:async()=>{}}},date,{timeout:()=>null},{confirm:()=>kind!=='declined'});
 await listeners.prepare();
 if(kind==='production'){assert.equal(calls.length,0);return;}
 if(['expired_v2','declined','foreign','other'].includes(kind)){const r=JSON.parse(nodes.result.textContent);assert.equal(r.allPassed,false);assert.deepEqual(calls,['list']);assert.ok(r.records[0].reason);return;}
 if(kind==='renew_conflict'){assert.deepEqual(calls,['list','revoke']);assert.equal(JSON.parse(nodes.result.textContent).allPassed,false);return;}
 if(intent){await listeners.run();assert.equal(calls.length,kind==='expired'?4:3);clock=intent.firstDue;}
 if(kind==='late'){clock=1490;await listeners.run();assert.deepEqual(calls,['list']);assert.ok(nodes.run.disabled);return;}
 await listeners.run();
 const r=JSON.parse(nodes.result.textContent);
 if(kind==='generic_409'){assert.equal(r.allPassed,false);assert.deepEqual(calls,['list','qa-scheduler','qa-scheduler','qa-scheduler']);return;}
 if(['cap','wrong_version','null_budget','negative_budget','wrong_limit'].includes(kind)){assert.equal(r.allPassed,false);assert.deepEqual(calls,['list','qa-scheduler']);return;}
 assert.equal(r.allPassed,true);assert.equal(r.records.length,kind==='expired'?11:intent?10:8);
 assert.equal(calls.includes('prepare'),Boolean(intent));assert.equal(calls.includes('confirm'),Boolean(intent));
 assert.equal(ticks,3);
 assert.equal(r.scope,renew?'owner-browser-synthetic-scheduler-manual-renew-only':kind==='fresh'?'owner-browser-synthetic-scheduler-manual-only':'owner-browser-synthetic-scheduler-manual-resume-only');
});
