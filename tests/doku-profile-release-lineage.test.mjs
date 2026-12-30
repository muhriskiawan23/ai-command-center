import test from 'node:test';
import assert from 'node:assert/strict';
import {combineDokuModuleEvidence,verifyDokuProfileOnlyLineage,DOKU_ATTESTED_UPLOAD_VERSION,DOKU_PROFILE_UPDATE_VERSION} from '../scripts/verify-doku-profile-release-lineage.mjs';
const source='a7a6a7276127fde0191e40e1d15d5518eda271eb';
function fixtures(){
 const profile={version:1,search:{SEARCH_DAILY_ATTEMPT_LIMIT_EXA:'3',SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY:'3',SEARCH_PROVIDER:'tavily',SEARCH_SHARED_BUDGET_ENABLED:'true'},checkout:'canary'};
 const a={id:DOKU_ATTESTED_UPLOAD_VERSION,annotations:{'workers/tag':'doku-canary-'+source.slice(0,12)},main_module:'index.js',modules:[{name:'index.js',content_type:'application/javascript+module',content_base64:Buffer.from('export default {}').toString('base64')}],resources:{script_runtime:{compatibility_date:'2026-10-28',compatibility_flags:[],assets:{}},bindings:[{name:'BOR_FEEDBACK_REPORT_OWNER_ID',type:'plain_text',text:'123456'},{name:'BOR_DOKU_PRODUCTION_PROFILE',type:'plain_text',text:JSON.stringify(profile)},{name:'TEST_SECRET',type:'secret_text'}]}};
 const b=structuredClone(a);b.id=DOKU_PROFILE_UPDATE_VERSION;b.annotations={'workers/message':'Updated variable: BOR_DOKU_PRODUCTION_PROFILE'};b.resources.bindings[1].text=JSON.stringify({...profile,checkout:'public'});return [a,b];
}
test('accept only exact tracked upload and dashboard profile transition with equal module',()=>assert.equal(verifyDokuProfileOnlyLineage(...fixtures()),source));
test('reject code, annotation, id, alternate profile or binding drift',()=>{
 for(const mutate of [(_,b)=>b.id='different',(_,b)=>b.annotations={},(a)=>a.annotations={},(_,b)=>b.modules[0].content_base64=Buffer.from('changed').toString('base64'),(_,b)=>b.resources.bindings[0].text='999999',(_,b)=>b.resources.bindings[1].text=b.resources.bindings[1].text.replace('"3"','"4"'),(_,b)=>b.resources.script_runtime.assets={changed:true},(_,b)=>b.resources.bindings.push({name:'EXTRA',type:'secret_text'})]){
 const [a,b]=fixtures();mutate(a,b);assert.throws(()=>verifyDokuProfileOnlyLineage(a,b));
 }
});

test('modern module evidence attaches only to matching legacy version metadata',()=>{
 const [a,b]=fixtures();const {modules,main_module,...metadata}=a;
 const combined=combineDokuModuleEvidence(metadata,{id:a.id,modules,main_module,resources:{bindings:[]}});
 assert.equal(verifyDokuProfileOnlyLineage(combined,b),source);
 assert.throws(()=>combineDokuModuleEvidence(metadata,{id:b.id,modules,main_module}));
 assert.throws(()=>combineDokuModuleEvidence(metadata,{id:a.id,modules:[],main_module}));
});
