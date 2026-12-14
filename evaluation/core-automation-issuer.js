// Offline explicit consent flow. No HTTP route or UI is installed. A trusted
// UI must display the exact proposal and submit confirmed:true only on approval.
import {randomUUID} from 'node:crypto';
import {automationConsentDigest,createAutomationConsentReceiptStore} from './core-automation-consent.js';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799;
const fields=['workspaceId','scheduleId','expectedVersion','intervalSeconds','firstDue','expiresAt'];
const shape=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
export function createAutomationConsentIssuer(db,{authenticateSession,now}={}){
 if(typeof authenticateSession!=='function'||typeof now!=='function')throw Error('issuer_unconfigured');
 const store=createAutomationConsentReceiptStore(db);
 function clock(){const t=now();if(!time(t))throw Error('invalid_server_clock');return t;}
 async function actor(request){
  const p=await authenticateSession(request),t=clock();
  if(p?.kind!=='user'||!id(p.subjectId)||!id(p.sessionRef)||!time(p.expiresAt)||p.expiresAt<=t)throw Error('authentication_required');
  return {p:Object.freeze({...p}),t};
 }
 function intent(p,x,ref){return Object.freeze({version:1,userId:p.subjectId,sessionRef:p.sessionRef,action:x.expectedVersion===0?'automation.create':'automation.renew',...Object.fromEntries(fields.map(k=>[k,x[k]])),consentRef:ref,taskAction:'automations.review_due',maxCostMicroUsd:0});}
 function tx(fn){db.exec('BEGIN IMMEDIATE');try{const out=fn();db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}}
 return Object.freeze({
  async prepare(request,input){
   if(!shape(input,fields))throw Error('invalid_proposal');
   const x=Object.freeze({...input}),{p,t}=await actor(request),ref='consent:'+randomUUID();
   const d=automationConsentDigest(intent(p,x,ref)),expiry=Math.min(t+60,p.expiresAt,x.firstDue);
   if(x.firstDue<=t||x.expiresAt-t>2592000||expiry<=t)return null;
   return tx(()=>{
    if(!db.prepare('SELECT 1 FROM core_workspaces WHERE user_id=? AND id=?').get(p.subjectId,x.workspaceId))return null;
    db.prepare('INSERT INTO core_automation_consent_proposals(consent_ref,user_id,workspace_id,intent_digest,issued_at,expires_at) VALUES(?,?,?,?,?,?)').run(ref,p.subjectId,x.workspaceId,d,t,expiry);
    return Object.freeze({...x,consentRef:ref,proposalExpiresAt:expiry,taskAction:'automations.review_due',maxCostMicroUsd:0});
   });
  },
  async confirm(request,input){
   if(!shape(input,[...fields,'consentRef','confirmed'])||input.confirmed!==true||!id(input.consentRef))throw Error('explicit_confirmation_required');
   const x=Object.freeze({...input}),{p,t}=await actor(request),i=intent(p,x,x.consentRef),d=automationConsentDigest(i);
   const expiry=Math.min(t+60,p.expiresAt,x.firstDue);
   if(expiry<=t||x.expiresAt-t>2592000)return null;
   return tx(()=>{
    const changed=db.prepare('UPDATE core_automation_consent_proposals SET confirmed_at=? WHERE consent_ref=? AND user_id=? AND workspace_id=? AND intent_digest=? AND issued_at<=? AND expires_at>? AND confirmed_at IS NULL').run(t,x.consentRef,p.subjectId,x.workspaceId,d,t,t).changes;
    if(changed!==1)return null;
    store.recordVerifiedConsent(i,t,expiry);
    return Object.freeze({consentRef:x.consentRef,receiptExpiresAt:expiry});
   });
  }
 });
}
