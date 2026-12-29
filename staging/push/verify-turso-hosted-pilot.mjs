// Isolated hosted synthetic smoke. No real push endpoint, no model calls,
// no production credentials. Temporary CI access is revoked by the caller.
import {randomBytes,randomUUID,generateKeyPairSync,createHash} from 'node:crypto';
const expectedHost='https://bor-ai-push-turso-pilot-20261229.muhriskiawan23.workers.dev';
const owner='bor-push-pilot';
const cookieName='__Host-borai_session';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const assert=(condition,label)=>{if(!condition)throw Error('hosted_smoke_'+label);};
export async function verifyHostedPilot({host,db,access}){
 assert(host===expectedHost&&/^[A-Za-z0-9_-]{43}$/.test(access),'identity');
 assert((await db.prepare('SELECT COUNT(*) AS n FROM users').first('n'))===0,'existing_users');
 assert((await db.prepare('SELECT COUNT(*) AS n FROM user_push_subscriptions').first('n'))===0,'existing_devices');
 let cookie='',stage='initial';
 const request=async(path,{body,auth=true,origin=host,method=body===undefined?'GET':'POST',redirect='error'}={})=>{
  assert(/^\/(?:api\/|pilot-)/.test(path)&&!path.includes('..'),'path');
  const headers={Origin:origin,'Sec-Fetch-Site':origin===host?'same-origin':'cross-site'};
  if(auth&&cookie)headers.Cookie=cookie;
  if(body!==undefined)headers['Content-Type']='application/json';
  return fetch(host+path,{method,headers,redirect,signal:AbortSignal.timeout(20000),...(body===undefined?{}:{body:JSON.stringify(body)})});
 };
 const json=async(path,options={},expected=200)=>{
  const r=await request(path,options);
  assert(r.status===expected,stage+'_http_'+r.status);
  try{return await r.json();}catch{throw Error('hosted_smoke_'+stage+'_invalid_response');}
 };
 try{
  stage='unauthenticated';await json('/api/push/config',{auth:false},401);await json('/api/reminders',{auth:false},401);
  stage='login';
  const login=await fetch(host+'/pilot-login',{method:'POST',headers:{Origin:host,'Sec-Fetch-Site':'same-origin','Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({access}),redirect:'manual',signal:AbortSignal.timeout(20000)});
  assert(login.status===303,'login_http_'+login.status);
  const raw=login.headers.get('set-cookie')??'';
  const match=new RegExp('^'+cookieName+'=([A-Za-z0-9_-]{43});').exec(raw);
  assert(match&&/Secure/i.test(raw)&&/HttpOnly/i.test(raw)&&/SameSite=Lax/i.test(raw),'cookie_flags');
  cookie=cookieName+'='+match[1];
  stage='auth_me';const me=await json('/api/auth/me');assert(me.authenticated===true&&me.user?.id===owner,'auth_me_identity');console.log('PASS protected login and authenticated identity');
  stage='push_config';const conf=await json('/api/push/config');assert(conf.enabled===true&&conf.deviceLimit===5&&/^[A-Za-z0-9_-]{87}$/.test(conf.vapidPublicKey),'push_config_contract');
  stage='push_cross_origin';await json('/api/push/config',{origin:'https://example.invalid'},403);
  stage='push_list';assert((await json('/api/push/devices')).devices?.length===0,'push_devices_empty');
  // This is synthetic metadata only: no Cron and no tick until it has been revoked.
  const kp=generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey.export({format:'jwk'});
  const endpoint='https://fcm.googleapis.com/fcm/send/bor-ci-'+randomBytes(18).toString('base64url');
  const subscription={endpoint,expirationTime:Date.now()+120000,keys:{p256dh:Buffer.concat([Buffer.from([4]),Buffer.from(kp.x,'base64url'),Buffer.from(kp.y,'base64url')]).toString('base64url'),auth:randomBytes(16).toString('base64url')}};
  stage='push_consent';await json('/api/push/register',{body:{subscription,confirm:false}},400);
  stage='push_register';const device=(await json('/api/push/register',{body:{subscription,confirm:true}})).device;
  assert(device?.provider==='fcm'&&typeof device.id==='string'&&!Object.hasOwn(device,'sealed'),'push_registration');
  stage='push_current';const digest=createHash('sha256').update(endpoint).digest('hex');
  assert((await json('/api/push/current',{body:{digest}})).device?.id===device.id,'push_current_match');
  stage='push_revoke';assert((await json('/api/push/revoke',{body:{id:device.id}})).revoked===true,'push_revoke');
  assert((await json('/api/push/devices')).devices?.length===0,'push_revoke_list');
  assert((await db.prepare('SELECT COUNT(*) AS n FROM user_push_subscriptions').first('n'))===0,'push_revoke_db');
  console.log('PASS push configuration, consent, registration, current lookup, and revocation (no provider send)');
  stage='reminder_preview';
  const due=new Date(Math.ceil((Date.now()+30000)/60000)*60000), iso=due.toISOString(),id=randomUUID();
  const preview=await json('/api/reminders/preview',{body:{message:'Ingatkan gw tanggal '+iso.slice(0,10)+' jam '+iso.slice(11,16)+' untuk BOR staging smoke',timezone:'UTC',requestId:id}});
  assert(preview.requiresConfirmation===true&&preview.nextDue===due.getTime()&&typeof preview.proposal==='string','preview_contract');
  assert((await db.prepare('SELECT COUNT(*) AS n FROM user_reminders').first('n'))===0,'preview_no_write');
  stage='reminder_confirmation_required';await json('/api/reminders/confirm',{body:{proposal:preview.proposal,confirm:false}},400);
  stage='reminder_confirm';const confirmed=await json('/api/reminders/confirm',{body:{proposal:preview.proposal,confirm:true}});assert(confirmed.reminder?.id===id,'reminder_id');
  stage='reminder_list';assert((await json('/api/reminders')).reminders?.some(r=>r.id===id),'reminder_list');
  await sleep(Math.max(0,due.getTime()-Date.now()+2000));
  stage='manual_tick';
  assert((await db.prepare('SELECT COUNT(*) AS n FROM user_push_subscriptions').first('n'))===0,'no_subscription_before_tick');
  const tick=await json('/pilot-tick',{method:'POST',body:{}});assert(tick.tick==='complete'&&tick.outbox?.length===0,'manual_tick_result');
  stage='inbox';const inbox=await json('/api/reminders/inbox');assert(inbox.notifications?.some(n=>n.reminder_id===id&&n.note==='BOR staging smoke'),'inbox_reminder');
  console.log('PASS reminder confirmation, manual tick and inbox delivery using live Turso');
  stage='logout';assert((await json('/api/auth/logout',{body:{}})).authenticated===false,'logout_result');
  stage='revoked_session';await json('/api/reminders',{},401);
  assert((await db.prepare('SELECT COUNT(*) AS n FROM sessions').first('n'))===0,'logout_session_db');
  console.log('PASS logout and stale-session denial');
 }finally{
  // Only the dedicated synthetic owner, proven absent before this run.
  await db.prepare("DELETE FROM users WHERE id=? AND email='pilot@example.invalid'").bind(owner).run();
  for(const table of ['users','sessions','user_reminders','user_reminder_inbox','user_push_subscriptions','user_push_outbox','user_push_attempts']){
   assert((await db.prepare('SELECT COUNT(*) AS n FROM '+table).first('n'))===0,'cleanup_'+table);
  }
  console.log('PASS synthetic rows cleaned; staging database empty');
 }
}
