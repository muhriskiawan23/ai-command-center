// Private server-side handoff. Core must independently authenticate admission;
// lab signs a stored outcome, not browser-supplied claims or provider proof.
// No dispatch, token access, public route or automatic retry.
import {createHash,randomUUID,sign} from 'node:crypto';
import {forgeReceiptSigningBytes} from './core-receipt-contract.mjs';
import {digestReviewedFiles} from './github-lab-adapter.mjs';
const fields=['bindingVersion','userId','workspaceId','taskId','stepId','runId','admissionRef','approvalRef','githubUserId','appId','installationId','repositoryId','action','baseRef','baseSha','patchDigest','actionDigest'];
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const numeric=x=>typeof x==='string'&&/^[1-9][0-9]{0,19}$/.test(x);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const repo='muhriskiawan23/bor-ai-coding-lab',repositoryId='1481415876',actor='308138823';
function normalize(a){
 if(!a||Object.keys(a).length!==fields.length||!fields.every(k=>Object.hasOwn(a,k)))throw Error('invalid_core_admission');
 const b=Object.freeze(Object.fromEntries(fields.map(k=>[k,a[k]])));
 if(b.bindingVersion!==2||!fields.slice(1,8).every(k=>id(b[k]))||
 !['githubUserId','appId','installationId','repositoryId'].every(k=>numeric(b[k]))||
 b.githubUserId!==actor||b.repositoryId!==repositoryId||b.action!=='forge.pull_request'||b.baseRef!=='refs/heads/main'||!sha(b.baseSha)||!hex(b.patchDigest)||
 b.actionDigest!==hash([2,b.action,hash([2,b.githubUserId,b.appId,b.installationId,b.repositoryId,b.baseRef,b.baseSha]),b.patchDigest]))throw Error('invalid_core_admission');
 return b;
}
export const coreReceiptSchema=`
CREATE TABLE forge_core_receipt_bindings (
 approval_id TEXT PRIMARY KEY REFERENCES forge_lab_approvals(id),
 session_ref TEXT NOT NULL REFERENCES forge_lab_sessions(ref),
 admission_ref TEXT NOT NULL UNIQUE, admission_json TEXT NOT NULL CHECK(json_valid(admission_json)),
 receipt_ref TEXT NOT NULL UNIQUE, envelope_json TEXT CHECK(envelope_json IS NULL OR json_valid(envelope_json))
);
`;
export function createCoreReceiptBridge(db,{verifyAdmission,issuer,audience,keyId,privateKey,now=Date.now}={}){
 if(!db?.prepare||typeof verifyAdmission!=='function'||![issuer,audience,keyId].every(id)||privateKey?.type!=='private'||privateKey.asymmetricKeyType!=='ed25519'||typeof now!=='function')throw Error('receipt_bridge_not_configured');
 const clock=()=>{const t=now();if(!Number.isSafeInteger(t)||t<0||t>Number.MAX_SAFE_INTEGER-120000)throw Error('invalid_clock');return t;};
 const read=(session,approvalId)=>db.prepare(`SELECT a.*,r.actor,r.repository_id,r.files_json,r.expires_at AS review_expiry,s.revoked,s.expires_at AS session_expiry
 FROM forge_lab_approvals a JOIN forge_lab_reviews r ON r.id=a.run_id AND r.session_ref=a.session_ref
 JOIN forge_lab_sessions s ON s.ref=a.session_ref AND s.actor=r.actor
 WHERE a.id=? AND a.session_ref=? AND r.actor=? AND r.base_sha=a.base_sha AND r.patch_digest=a.patch_digest`).get(approvalId,session.sessionRef,actor);
 const validSession=(s)=>s?.authenticated===true&&s.githubUserId===actor&&typeof s.sessionRef==='string'&&s.sessionRef.length>0;
 const match=(r,b)=>r&&r.run_id===b.runId&&r.id===b.approvalRef&&r.repository_id===b.repositoryId&&r.base_sha===b.baseSha&&r.patch_digest===b.patchDigest&&digestReviewedFiles(JSON.parse(r.files_json))===b.patchDigest;
 const live=(r,at)=>r&&r.revoked===0&&r.session_expiry>at&&r.review_expiry>at&&r.expires_at>at;
 const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const out=fn();db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}};
 const readBound=(s,b)=>db.prepare('SELECT admission_json FROM forge_core_receipt_bindings WHERE approval_id=? AND session_ref=?').get(b.approvalRef,s.sessionRef);
 const publication=Object.freeze({
  async recoverReceipt(session,input){
   if(!validSession(session))return null;
   const s=Object.freeze({...session}),b=normalize(input),encoded=JSON.stringify(b);
   if(readBound(s,b)?.admission_json!==encoded||await verifyAdmission(b,s)!==true)return null;
   if(!validSession(session)||session.sessionRef!==s.sessionRef||readBound(s,b)?.admission_json!==encoded)return null;
   return publication.issueReceipt(s,b.approvalRef);
  },
  async bindAdmission(session,input){
   if(!validSession(session))return false;
   const s=Object.freeze({...session}),b=normalize(input),encoded=JSON.stringify(b);
   const before=read(s,b.approvalRef);if(!match(before,b)||!live(before,clock())||before.consumed_by!==null)return false;
   // External verifier is trusted server-to-server, never a client approval.
   if(await verifyAdmission(b,s)!==true||!validSession(session)||session.sessionRef!==s.sessionRef||JSON.stringify(normalize(input))!==encoded)return false;
   return tx(()=>{
    const current=read(s,b.approvalRef);
    if(!match(current,b)||!live(current,clock())||current.consumed_by!==null)return false;
    const existing=db.prepare('SELECT session_ref,admission_json FROM forge_core_receipt_bindings WHERE approval_id=?').get(b.approvalRef);
    if(existing)return existing.session_ref===s.sessionRef&&existing.admission_json===encoded;
    db.prepare('INSERT INTO forge_core_receipt_bindings(approval_id,session_ref,admission_ref,admission_json,receipt_ref) VALUES(?,?,?,?,?)').run(b.approvalRef,s.sessionRef,b.admissionRef,encoded,'forge:'+randomUUID());
    return true;
   });
  },
  async publishBound(authority,session,approvalId,{getToken,fetcher}={}){
   if(!validSession(session)||!id(approvalId)||typeof authority?.publish!=='function')return {ok:false,phase:'authorization'};
   const admitted=Object.freeze({...session});
   const linked=db.prepare('SELECT admission_json FROM forge_core_receipt_bindings WHERE approval_id=? AND session_ref=?').get(approvalId,admitted.sessionRef);
   if(!linked)return {ok:false,phase:'authorization'};
   const b=normalize(JSON.parse(linked.admission_json));
   const authorizeCore=async()=>{
    if(!validSession(session)||session.sessionRef!==admitted.sessionRef)return false;
    const current=read(admitted,approvalId);
    if(!match(current,b)||!live(current,clock()))return false;
    if(await verifyAdmission(b,admitted)!==true)return false;
    const latest=db.prepare('SELECT admission_json FROM forge_core_receipt_bindings WHERE approval_id=? AND session_ref=?').get(approvalId,admitted.sessionRef);
    return validSession(session)&&session.sessionRef===admitted.sessionRef&&latest?.admission_json===linked.admission_json&&match(read(admitted,approvalId),b)&&live(read(admitted,approvalId),clock());
   };
   if(!await authorizeCore())return {ok:false,phase:'authorization'};
   return authority.publish(admitted,{runId:b.runId,approvalId,getToken,fetcher,authorizeCore});
  },
  // Called by a trusted reconciliation service, not a browser. A revoked
  // original session may have an uncertain external effect; record that
  // metadata without restoring dispatch authority. No result is inferred
  // from a consumed approval with no durable outcome (crash -> held).
  issueReceipt(session,approvalId){
   if(!validSession(session)||!id(approvalId))return null;
   return tx(()=>{
    const binding=db.prepare('SELECT * FROM forge_core_receipt_bindings WHERE approval_id=? AND session_ref=?').get(approvalId,session.sessionRef);
    if(!binding)return null;
    const b=normalize(JSON.parse(binding.admission_json)),r=read(session,approvalId);
    if(!match(r,b)||!r.consumed_by||!r.outcome||typeof r.result_json!=='string')return null;
    const at=clock();
    if(binding.envelope_json){
     const old=JSON.parse(binding.envelope_json);
     return old.expiresAt>at&&old.issuedAt<=at?old:null;
    }
    const stored=JSON.parse(r.result_json);
    const positive=r.outcome==='verified_draft'&&stored.ok===true&&stored.phase==='draft'&&
     stored.branch==='forge/review-'+b.patchDigest.slice(0,12)&&sha(stored.commit)&&stored.commit!==b.baseSha&&
     Number.isSafeInteger(stored.pullRequest)&&stored.pullRequest>0&&stored.url==='https://github.com/'+repo+'/pull/'+stored.pullRequest;
    if(r.outcome==='verified_draft'&&!positive)return null;
    if(!positive&&(r.outcome!=='reconciliation_required'||stored.ok!==false))return null;
    const receipt={version:1,...b,receiptRef:binding.receipt_ref,outcome:positive?'draft_verified':'unknown',
     draft:positive?true:null,merged:positive?false:null,parentSha:positive?b.baseSha:null,headSha:positive?stored.commit:null,
     pullRequest:positive?stored.pullRequest:null,externalEffect:positive?null:'unknown'};
    const e={version:1,issuer,audience,keyId,issuedAt:at,expiresAt:at+120000,receipt,signature:''};
    e.signature=sign(null,forgeReceiptSigningBytes(e),privateKey).toString('base64url');
    const result=db.prepare('UPDATE forge_core_receipt_bindings SET envelope_json=? WHERE approval_id=? AND envelope_json IS NULL').run(JSON.stringify(e),approvalId);
    if(Number(result.changes)!==1)throw Error('receipt_persistence_failed');
    return e;
   });
  }
 });
 return publication;
}
