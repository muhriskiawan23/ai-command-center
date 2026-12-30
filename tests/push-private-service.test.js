import test from 'node:test';
import assert from 'node:assert/strict';
import {withPrivatePushService,privatePushConfigAllowed,forwardPrivatePush,forwardPrivatePushTick,createPrivatePushWorker} from '../src/notifications/push-private-service.js';
const origin='https://app.getborai.com',owner='synthetic-owner',hash='a'.repeat(64);
const deps={getSession:async()=>({id:owner}),activeSessionHash:async()=>hash};
const reply=()=>Response.json({devices:[]});
test('compact production requires existing reminders and exact service binding; local pilot unchanged',()=>{
 const base={BOR_CORE_RELEASE_CONFIG:'{}',BOR_FEEDBACK_REPORT_OWNER_ID:owner,BOR_USER_REMINDERS_ENABLED:'true',BOR_USER_REMINDER_TICK_ENABLED:'true'};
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
 const env={BOR_PUSH_PRIVATE_MODE:'v1',BOR_PUSH_CANARY_OWNER_ID:owner,DB:{},BOR_PUSH_APP_ORIGIN:origin};
 const binding={BOR_PUSH_SERVICE:{fetch:r=>worker.fetch(r,env)}};
 await forwardPrivatePushTick(binding);assert.equal(calls,1);
 const request=new Request('https://bor-push.internal/tick',{method:'POST'});
 assert.equal((await worker.fetch(request,env)).status,404);assert.equal(calls,1);
 assert.equal((await worker.fetch(new Request(origin+'/api/push/devices',{headers:{Origin:origin,'X-BOR-Internal-Push':'v1','X-BOR-Push-Owner':owner,'X-BOR-Push-Session':hash,Cookie:'raw'}}),env)).status,404);
});
test('private service revalidates exact active session before storage or provider I/O',async()=>{
 let queries=0;const worker=createPrivatePushWorker();
 const env={BOR_PUSH_PRIVATE_MODE:'v1',BOR_PUSH_CANARY_OWNER_ID:owner,DB:{prepare(sql){assert.match(sql,/FROM sessions/);return {bind(...args){assert.deepEqual(args.slice(0,2),[owner,hash]);return {first:async()=>{queries++;return null;}};}}}},BOR_PUSH_APP_ORIGIN:origin,BOR_USER_PUSH_ENABLED:'true'};
 const res=await worker.fetch(new Request(origin+'/api/push/devices',{headers:{Origin:origin,'X-BOR-Internal-Push':'v1','X-BOR-Push-Owner':owner,'X-BOR-Push-Session':hash}}),env);
 assert.equal(res.status,401);assert.equal(queries,1);
});

test('production config and proxy are owner-only and fail closed with missing owner configuration',async()=>{
 const base={BOR_CORE_RELEASE_CONFIG:'{}',BOR_USER_REMINDERS_ENABLED:'true',BOR_USER_REMINDER_TICK_ENABLED:'true',BOR_PUSH_SERVICE:{fetch:async()=>{throw Error('must not forward');}}};
 assert.equal(withPrivatePushService(base).BOR_USER_PUSH_ENABLED,'false');
 const configured={...base,BOR_FEEDBACK_REPORT_OWNER_ID:owner};
 const request=new Request(origin+'/api/push/devices',{headers:{Origin:origin}});
 assert.equal(await privatePushConfigAllowed(request,configured,async()=>({id:owner})),true);
 assert.equal(await privatePushConfigAllowed(request,configured,async()=>({id:'other-user'})),false);
 assert.equal(await privatePushConfigAllowed(request,configured,async()=>null),false);
 assert.equal(await privatePushConfigAllowed(request,configured,async()=>{throw Error('no session');}),false);
 assert.equal(await privatePushConfigAllowed(request,base,async()=>({id:owner})),false);
 assert.equal((await forwardPrivatePush(request,configured,{getSession:async()=>({id:'other-user'}),activeSessionHash:async()=>{throw Error('must not read hash');}})).status,404);
});
test('private worker rejects unconfigured canary and different owner before database or delivery',async()=>{
 let calls=0;
 const worker=createPrivatePushWorker({delivery:async()=>{calls++;}});
 const base={BOR_PUSH_PRIVATE_MODE:'v1',DB:{prepare(){throw Error('must not read');}},BOR_PUSH_APP_ORIGIN:origin};
 const tick=new Request('https://bor-push.internal/tick',{method:'POST',headers:{'X-BOR-Internal-Push':'v1'}});
 assert.equal((await worker.fetch(tick,base)).status,404);
 const request=new Request(origin+'/api/push/devices',{headers:{Origin:origin,'X-BOR-Internal-Push':'v1','X-BOR-Push-Owner':'other-user','X-BOR-Push-Session':hash}});
 assert.equal((await worker.fetch(request,{...base,BOR_PUSH_CANARY_OWNER_ID:owner})).status,404);
 assert.equal(calls,0);
});

test('compact account push translates only the official custom domain to the deployed private origin',async()=>{
 const canonical='https://ai-command-center.muhriskiawan23.workers.dev';
 const requests=[];
 const env={BOR_CORE_RELEASE_CONFIG:'{}',BOR_FEEDBACK_REPORT_OWNER_ID:owner,BOR_PUSH_SERVICE:{async fetch(req){requests.push(req);return reply();}}};
 const path='/api/push/devices';
 assert.equal((await forwardPrivatePush(new Request(origin+path,{headers:{Origin:origin}}),env,deps)).status,200);
 assert.equal(requests[0].url,canonical+path);
 assert.equal(requests[0].headers.get('Origin'),canonical);
 assert.equal(requests[0].headers.get('X-BOR-Push-Session'),hash);
 assert.equal((await forwardPrivatePush(new Request(origin+path,{headers:{'Sec-Fetch-Site':'same-origin'}}),env,deps)).status,200);
 assert.equal(requests[1].url,canonical+path);
 assert.equal(requests[1].headers.has('Origin'),false);
 assert.equal((await forwardPrivatePush(new Request(canonical+path,{headers:{Origin:canonical}}),env,deps)).status,200);
 assert.equal(requests[2].url,canonical+path);
 const body={digest:'synthetic-only'};
 assert.equal((await forwardPrivatePush(new Request(origin+'/api/push/current',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)}),env,deps)).status,200);
 assert.deepEqual(await requests[3].json(),body);
 assert.equal(requests[3].headers.get('Origin'),canonical);
 const unknown='https://unrelated.invalid';
 assert.equal((await forwardPrivatePush(new Request(unknown+path,{headers:{Origin:unknown}}),env,deps)).status,403);
 assert.equal((await forwardPrivatePush(new Request(origin+path,{headers:{Origin:unknown}}),env,deps)).status,403);
 assert.equal((await forwardPrivatePush(new Request(origin+path,{headers:{Origin:origin,'Sec-Fetch-Site':'cross-site'}}),env,deps)).status,403);
 assert.equal((await forwardPrivatePush(new Request(origin+path,{headers:{Origin:origin}}),env,{...deps,getSession:async()=>null})).status,401);
 assert.equal(requests.length,4);
});
