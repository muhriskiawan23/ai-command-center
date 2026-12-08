import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{nextPrivatePhase,runPrivateTick} from '../hosted-qa-phase-worker.mjs';
const names=['phase-one','phase-two','phase-core','phase-typed','phase-mixed','phase-gateway','phase-outbox','phase-outbox-recovery'],counts=[7,7,4,3,3,2,1,2];
const now=1000,controller={cron:'* * * * *',scheduledTime:now};
function harness({mode='synthetic',expires=2000,fail=false,initial=[]}={}){
 const rows=new Map(initial.map(r=>[r.phase,{...r}])),calls=[];
 const DB={prepare(sql){return {
  first:async()=>({mode,expires_at:expires}),
  all:async()=>({results:[...rows.values()].map(x=>({...x}))}),
  bind(...args){return {run:async()=>{
   if(sql.startsWith('INSERT')){
    const [phase,clock,count]=args;
    if(mode!=='synthetic'||clock>=expires||rows.size!==count||rows.has(phase)||[...rows.values()].some(r=>r.state!=='passed'))return {meta:{changes:0}};
    rows.set(phase,{phase,state:'started'});return {meta:{changes:1}};
   }
   if(sql.startsWith('UPDATE')){
    const [state,evidence,phase]=args;
    if(rows.get(phase)?.state!=='started')return {meta:{changes:0}};
    rows.set(phase,{phase,state,evidence:JSON.parse(evidence)});return {meta:{changes:1}};
   }
   throw Error('unexpected SQL');
  }}}
 }}};
 const run=async(request,env)=>{
  assert.deepEqual(Object.keys(env),['DB']);
  const phase=new URL(request.url).pathname.slice(1);calls.push(phase);
  return Response.json({cases:Array.from({length:counts[names.indexOf(phase)]},()=>phase),providerBindings:0,syntheticInvocations:1},{status:fail?500:200});
 };
 return {DB,rows,calls,run,tick:(extra={})=>runPrivateTick(controller,{DB,...extra},run,now)};
}
test('ordered prefix rejects gaps, duplicates, unknown or incomplete records',()=>{
 assert.equal(nextPrivatePhase([]),'phase-one');
 assert.equal(nextPrivatePhase([{phase:'phase-two',state:'passed'}]),null);
 assert.equal(nextPrivatePhase([{phase:'phase-one',state:'started'}]),null);
 assert.equal(nextPrivatePhase([{phase:'phase-one',state:'passed'},{phase:'phase-one',state:'passed'}]),null);
 assert.equal(nextPrivatePhase([{phase:'provider',state:'passed'}]),null);
});
test('eight ticks produce 29 cases and never dispatch again',async()=>{
 const h=harness();
 for(let i=0;i<10;i++)await h.tick();
 assert.deepEqual(h.calls,names);
 assert.equal([...h.rows.values()].flatMap(r=>r.evidence.cases).length,29);
 assert.ok([...h.rows.values()].every(r=>r.state==='passed'&&!r.evidence.providerInvoked));
 assert.equal((await worker.fetch()).status,404);
});
test('simultaneous ticks cannot claim the same phase twice',async()=>{
 const h=harness();
 await Promise.all([h.tick(),h.tick(),h.tick()]);
 assert.deepEqual(h.calls,['phase-one']);
 assert.equal(h.rows.size,1);
});
test('failed or interrupted phase prevents later ticks',async()=>{
 const h=harness({fail:true});await h.tick();await h.tick();
 assert.deepEqual(h.calls,['phase-one']);assert.equal(h.rows.get('phase-one').state,'failed');
 const interrupted=harness({initial:[{phase:'phase-one',state:'started'}]});
 await interrupted.tick();assert.deepEqual(interrupted.calls,[]);
});
test('off, expired, wrong cron or provider binding cannot execute',async()=>{
 for(const h of [harness({mode:'off'}),harness({expires:now})]){await h.tick();assert.deepEqual(h.calls,[]);}
 const h=harness();await h.tick({AI:{}});await runPrivateTick({cron:'other'},{DB:h.DB},h.run,now);
 assert.deepEqual(h.calls,[]);
});
