import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {maybeHandleLibraryReminderScheduled} from '../src/automations/reminder-runtime.js';
const src=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8');
test('shared cron delivers reminder before push, Library remains independent, and disabled push is inert',async()=>{
 const trace=[];let promises=[];
 const env={BOR_USER_REMINDERS_ENABLED:'true',BOR_USER_REMINDER_TICK_ENABLED:'true',BOR_LIBRARY_ENABLED:'true',BOR_LIBRARY_BUCKET:{},DB:{prepare(q){assert.match(q,/SELECT user_id,id/);return {bind(){return {all:async()=>{trace.push('reminder');return {success:true,results:[]}}}}}}}};
 const run=async e=>{promises=[];assert.equal(maybeHandleLibraryReminderScheduled({cron:'* * * * *',scheduledTime:Date.UTC(2026,11,28,15,17)},e,{waitUntil:p=>promises.push(p)},async()=>trace.push('library'),async()=>{trace.push('push');throw Error('simulated push failure')}),true);await Promise.all(promises)};
 await run(env);assert.deepEqual(trace.sort(),['library','reminder']);
 trace.length=0;
 await run({...env,BOR_USER_PUSH_ENABLED:'true',BOR_USER_PUSH_OUTBOX_ENABLED:'true',BOR_USER_PUSH_SEND_ENABLED:'true'});
 assert.ok(trace.includes('library'));assert.ok(trace.indexOf('reminder')<trace.indexOf('push'));
});
test('actual BOR app settings use exact canonical candidate source and session reset',()=>{
 for(const file of ['push-settings.js','push-settings.css','bor-push-worker.js'])assert.equal(src('public/'+file),src('staging/push/'+file));
 assert.match(src('public/app.js'),/async function signOut\(\)\{\s*resetPushSettings\(\)/);
 assert.match(src('public/app.js'),/epoch===pushEpoch&&active\(\)/);
 assert.match(src('src/index.js'),/handlePushRoute\(request, env, \{getSession,activeSessionHash:activeChatSessionHash,readJsonRequest\}\)/);
 assert.match(src('public/index.html'),/id="pushSettings"[^>]*hidden/);
});
test('hosted pilot cannot fall through to production, chat or payment APIs',()=> {
 const s=src('staging/push/hosted-worker.js');
 assert.match(s,/bor_push_staging_identity/);assert.match(s,/env\.AI\|\|env\.BOR_LIBRARY_BUCKET/);
 assert.match(s,/if\(!allowedApi\.test\(url\.pathname\)\)return deny\(\)/);
 assert.match(s,/if\(!await session\(request,env\)\)return json\(\{error:'auth_required'\}/);
});
