import test from 'node:test';
import assert from 'node:assert/strict';
import {preserveActiveVars} from '../scripts/active-binding-config.mjs';
const secrets = Array.from({length:12},(_,i)=>`SECRET_${i}`);
const infra = ['AI:ai','ASSETS:assets','DB:d1','CHAT_LIMITER:ratelimit','BOR_VOICE_STATUS:service'];
const fixture = () => ({deployment:{versions:[{version_id:'fixture-active',percentage:100}]},version:{id:'fixture-active',resources:{bindings:[
  {name:'BOR_VOICE_ENABLED',type:'plain_text',text:'false'},
  ...Array.from({length:31},(_,i)=>({name:`VAR_${i}`,type:'plain_text',text:`synthetic-${i}`})),
  ...secrets.map(name=>({name,type:'secret_text',text:'synthetic-secret-never-copy'})),
  ...infra.map(s=>{const [name,type]=s.split(':');return {name,type};})
]}}});
const vars = ['BOR_VOICE_ENABLED',...Array.from({length:31},(_,i)=>`VAR_${i}`)];
const run = x => preserveActiveVars(x,secrets,infra,vars);
const reject = x => assert.throws(()=>run(x),/failed release preflight/);
test('exact 49 binding snapshot preserves 32 plain-text variables and secret names only',()=>{const r=run(fixture());assert.equal(r.bindingCount,49);assert.equal(Object.keys(r.vars).length,32);assert.equal(r.vars.VAR_30,'synthetic-30');assert.equal(r.secretNames.length,12);assert.ok(!JSON.stringify(r).includes('synthetic-secret-never-copy'));});
test('32-binding candidate missing 17 variables fails closed',()=>{const x=fixture();x.version.resources.bindings.splice(1,17);reject(x);});
test('inactive snapshot fails closed',()=>{const x=fixture();x.version.id='fixture-inactive';reject(x);});
test('partial rollout fails closed',()=>{const x=fixture();x.deployment.versions=[{version_id:'fixture-active',percentage:95},{version_id:'other',percentage:5}];reject(x);});
test('duplicates fail closed',()=>{const x=fixture();x.version.resources.bindings[1].name='BOR_VOICE_ENABLED';reject(x);});
test('secret replacement fails closed',()=>{const x=fixture();x.version.resources.bindings.find(b=>b.type==='secret_text').name='REPLACEMENT';reject(x);});
test('infra binding type mismatch fails closed',()=>{const x=fixture();x.version.resources.bindings.find(b=>b.name==='DB').type='service';reject(x);});
test('voice enabled fails closed without exposing values',()=>{const x=fixture();x.version.resources.bindings[0].text='true';reject(x);});
test('missing variable value fails closed',()=>{const x=fixture();delete x.version.resources.bindings[1].text;reject(x);});
test('same-count configuration name drift fails closed',()=>{const x=fixture();x.version.resources.bindings[1].name='OTHER_VARIABLE';reject(x);});
