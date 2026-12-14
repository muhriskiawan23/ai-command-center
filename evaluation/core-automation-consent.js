// Offline one-shot consent receipt store. Only a trusted issuer may call record.
// The issuer must authenticate the owner/session and obtain explicit approval of
// the exact intent before recording it. This is not an authentication service.
// A consumed receipt is never restored if a later session check or write fails.
import {createHash} from 'node:crypto';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799;
const keys=['version','userId','workspaceId','scheduleId','sessionRef','action','expectedVersion','consentRef','intervalSeconds','firstDue','expiresAt','taskAction','maxCostMicroUsd'];
export function automationConsentDigest(x){
 if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).length!==keys.length||!keys.every(k=>Object.hasOwn(x,k))||
    x.version!==1||![x.userId,x.workspaceId,x.scheduleId,x.sessionRef,x.consentRef].every(id)||
    !['automation.create','automation.renew'].includes(x.action)||!Number.isSafeInteger(x.expectedVersion)||
    (x.action==='automation.create'?x.expectedVersion!==0:x.expectedVersion<1||x.expectedVersion===Number.MAX_SAFE_INTEGER)||
    !Number.isSafeInteger(x.intervalSeconds)||x.intervalSeconds<60||x.intervalSeconds>2592000||
    !time(x.firstDue)||!time(x.expiresAt)||x.expiresAt<=x.firstDue||
    x.taskAction!=='automations.review_due'||x.maxCostMicroUsd!==0)throw Error('invalid_consent_intent');
 return createHash('sha256').update(JSON.stringify(['bor-automation-consent-v1',...keys.map(k=>x[k])])).digest('hex');
}
export function createAutomationConsentReceiptStore(db){
 if(db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)throw Error('foreign_keys_required');
 return Object.freeze({
  recordVerifiedConsent(intent,issuedAt,receiptExpiresAt){
   const d=automationConsentDigest(intent);
   if(!time(issuedAt)||!time(receiptExpiresAt)||receiptExpiresAt<=issuedAt||receiptExpiresAt-issuedAt>60||
      intent.firstDue<=issuedAt||intent.expiresAt-issuedAt>2592000)throw Error('invalid_receipt_window');
   db.prepare('INSERT INTO core_automation_consent_receipts(consent_ref,user_id,workspace_id,intent_digest,issued_at,expires_at) VALUES(?,?,?,?,?,?)').run(intent.consentRef,intent.userId,intent.workspaceId,d,issuedAt,receiptExpiresAt);
   return d;
  },
  consumeVerifiedConsent(intent,now){
   const d=automationConsentDigest(intent);
   if(!time(now))throw Error('invalid_clock');
   if(now>=intent.firstDue)return false;
   return db.prepare('UPDATE core_automation_consent_receipts SET consumed_at=? WHERE consent_ref=? AND user_id=? AND workspace_id=? AND intent_digest=? AND issued_at<=? AND expires_at>? AND consumed_at IS NULL').run(now,intent.consentRef,intent.userId,intent.workspaceId,d,now,now).changes===1;
  }
 });
}
