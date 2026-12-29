import test from 'node:test';
import assert from 'node:assert/strict';
import {withPrivatePushService,forwardPrivatePush,forwardPrivatePushTick,createPrivatePushWorker} from '../src/notifications/push-private-service.js';
const origin='https://app.getborai.com',owner='synthetic-owner',hash='a'.repeat(64);
const deps={getSession:async()=>({id:owner}),activeSessionHash:async()=>hash};
const reply=()=>Response.json({devices:[]});
test('compact production requires existing reminders and exact service binding; local pilot unchanged',()=>{
 const base={BOR_CORE_RELEASE_CONFIG:'{}',BOR_USER_REMINDERS_ENABLED:'true',BOR_USER_REMINDER_TICK_ENABLED:'true'};
 assert.equal(withPrivatePushService({...base,BOR_USER_PUSH_ENABLED:'true'}).BOR_USER_PUSH_ENABLED,'false');
 assert.equal(withPrivatePushService({...base,BOR_PUSH_SERVICE:{fetch(){}}}).BOR_USER_PUSH_SEND_ENABLED,'true');
 assert.equal(withPrivatePushService({...base,BOR_USER_REMINDERS_ENABLED:'false',BOR_PUSH_SERVICE:{fetch(){}}}).BOR_USER_PUSH_SEND_ENABLED,'false');
 const local={BOR_USER_PUSH_ENABLED:'true'};assert.equal(withPrivatePushService(local),local);
});
test('forward only trusted session identity and never user Cookie, Authorization or forged internal headers',async()=>{
 let captured;const env={BOR_PUSH_SERVICE:{async fetch(req){captured=req;return reply();}}};
 const req=new Request(origin+'/api/push/devices',{headers:{Origin:origin,Cookie:'secret',Authorization:'Bearer fake','X-BOR-Push-Owner':'attacker','X-BOR-Push-Session':'fake'}});
 const res=await forwardPrivatePush(req,env,deps);
 assert.equal(res.status,200);assert.equal(captured.headers.get('X-BOR-Push-Owner'),owner);assert.equal(captured.headers.get('X-BOR-Push-Session'),hash);
 assert.equal(captured.headers.has('Cookie'),false);assert.equal(captured.headers.has('Authorization'),false);
 assert.equal((await forwardPrivatePush(new Request(origin+'/api/push/devices',{headers:{Origin:'https://evil.invalid'}}),env,deps)).status,403);
 assert.equal((await forwardPrivatePush(new Request(origin+'/api/push/tick',{headers:{Origin:origin}}),env,deps)).status,404);
});
test('POST body preserved and unauthenticated or redirected requests fail closed',async()=>{
 let seen;const env={BOR_PUSH_SERVICE:{async fetch(r){seen=await r.json();return Response.json({ok:true});}}};
 const req=()=>new Request(origin+'/api/push/current',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({digest:'x'})});
 assert.equal((await forwardPrivatePush(req(),env,deps)).status,200);assert.deepEqual(seen,{digest:'x'});
 assert.equal((await forwardPrivatePush(req(),env,{...deps,getSession:async()=>null})).status,401);
 const redirected={BOR_PUSH_SERVICE:{fetch:async()=>Response.redirect('https://evil.invalid',302)}};
 assert.equal((await forwardPrivatePush(req(),redirected,deps)).status,503);
});
test('private delivery tick is not a user route, no Cron handler, missing private guard is denied',async()=>{
 let calls=0;const worker=createPrivatePushWorker({delivery:async()=>{calls++;}});
 assert.equal(worker.scheduled,undefined);
 const env={BOR_PUSH_PRIVATE_MODE:'v1',DB:{},BOR_PUSH_APP_ORIGIN:origin};
 const binding={BOR_PUSH_SERVICE:{fetch:r=>worker.fetch(r,env)}};
 await forwardPrivatePushTick(binding);assert.equal(calls,1);
 const request=new Request('https://bor-push.internal/tick',{method:'POST'});
 assert.equal((await worker.fetch(request,env)).status,404);assert.equal(calls,1);
 assert.equal((await worker.fetch(new Request(origin+'/api/push/devices',{headers:{Origin:origin,'X-BOR-Internal-Push':'v1','X-BOR-Push-Owner':owner,'X-BOR-Push-Session':hash,Cookie:'raw'}}),env)).status,404);
});
test('private service revalidates exact active session before storage or provider I/O',async()=>{
 let queries=0;const worker=createPrivatePushWorker();
 const env={BOR_PUSH_PRIVATE_MODE:'v1',DB:{prepare(sql){assert.match(sql,/FROM sessions/);return {bind(...args){assert.deepEqual(args.slice(0,2),[owner,hash]);return {first:async()=>{queries++;return null;}};}}}},BOR_PUSH_APP_ORIGIN:origin,BOR_USER_PUSH_ENABLED:'true'};
 const res=await worker.fetch(new Request(origin+'/api/push/devices',{headers:{Origin:origin,'X-BOR-Internal-Push':'v1','X-BOR-Push-Owner':owner,'X-BOR-Push-Session':hash}}),env);
 assert.equal(res.status,401);assert.equal(queries,1);
});
