// Local server boundary prototype. Trusted transport adapters must resolve real
// sessions and verified consent receipts; browser claims are never principals.
// No timer, connector, provider call or HTTP route is installed by this module.
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799;
const version=x=>Number.isSafeInteger(x)&&x>=1;
const shape=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const common=['workspaceId','scheduleId','expectedVersion'];
const consentKeys=[...common,'consentRef','intervalSeconds','firstDue','expiresAt'];
const reviewKeys=[...common,'expectedDue'];
export function createAutomationController({service,authenticateSession,verifyConsent,now}={}){
 if(!service||!['create','renew','revokeAndCancelPending','acknowledgeReview','cancelPending'].every(k=>typeof service[k]==='function')||![authenticateSession,verifyConsent,now].every(f=>typeof f==='function'))throw Error('controller_not_configured');
 function clock(){const t=now();if(!time(t))throw Error('invalid_server_clock');return t;}
 async function actor(transport){
  const p=await authenticateSession(transport), t=clock();
  if(p?.kind!=='user'||!id(p.subjectId)||!id(p.sessionRef)||!time(p.expiresAt)||p.expiresAt<=t)throw Error('authentication_required');
  return Object.freeze({userId:p.subjectId,sessionRef:p.sessionRef,expiresAt:p.expiresAt});
 }
 function parse(input,keys){
  if(!shape(input,keys)||!id(input.workspaceId)||!id(input.scheduleId))throw Error('invalid_request');
  return Object.freeze({...input});
 }
 const scope=(p,x)=>Object.freeze({userId:p.userId,workspaceId:x.workspaceId,scheduleId:x.scheduleId});
 async function changeConsent(transport,input,renew){
  const x=parse(input,consentKeys);
  if((renew?!version(x.expectedVersion)||x.expectedVersion===Number.MAX_SAFE_INTEGER:x.expectedVersion!==0)||!id(x.consentRef)||!Number.isSafeInteger(x.intervalSeconds)||x.intervalSeconds<60||x.intervalSeconds>2592000||!time(x.firstDue)||!time(x.expiresAt)||x.expiresAt<=x.firstDue)throw Error('invalid_consent_request');
  const p=await actor(transport), s=scope(p,x), before=clock();
  if(x.firstDue<=before||x.expiresAt-before>2592000)return null;
  // The external verifier must check explicit, authenticated approval of all
  // these fields and a fresh server-issued receipt; equality is not proof.
  const intent=Object.freeze({version:1,...s,sessionRef:p.sessionRef,action:renew?'automation.renew':'automation.create',expectedVersion:x.expectedVersion,consentRef:x.consentRef,intervalSeconds:x.intervalSeconds,firstDue:x.firstDue,expiresAt:x.expiresAt,taskAction:'automations.review_due',maxCostMicroUsd:0});
  if(await verifyConsent(intent,before)!==true)return null;
  const again=await actor(transport), t=clock();
  if(again.userId!==p.userId||again.sessionRef!==p.sessionRef||t<before||t>=p.expiresAt||t>=again.expiresAt||x.firstDue<=t||t-before>60)return null;
  const c={consentRef:x.consentRef,intervalSeconds:x.intervalSeconds,firstDue:x.firstDue,expiresAt:x.expiresAt,now:t};
  return renew?service.renew(s,x.expectedVersion,c):service.create(s,c);
 }
 return Object.freeze({
  create:(transport,input)=>changeConsent(transport,input,false),
  renew:(transport,input)=>changeConsent(transport,input,true),
  async revoke(transport,input){const x=parse(input,common);if(!version(x.expectedVersion))throw Error('invalid_version');const p=await actor(transport);return service.revokeAndCancelPending(scope(p,x),x.expectedVersion);},
  async acknowledge(transport,input){const x=parse(input,reviewKeys);if(!version(x.expectedVersion)||!time(x.expectedDue))throw Error('invalid_occurrence');const p=await actor(transport),t=clock();if(t>=p.expiresAt)return null;return service.acknowledgeReview(scope(p,x),{expectedVersion:x.expectedVersion,expectedDue:x.expectedDue,now:t});},
  async cancel(transport,input){const x=parse(input,reviewKeys);if(!version(x.expectedVersion)||!time(x.expectedDue))throw Error('invalid_occurrence');const p=await actor(transport);return service.cancelPending(scope(p,x),{expectedVersion:x.expectedVersion,expectedDue:x.expectedDue});}
 });
}
