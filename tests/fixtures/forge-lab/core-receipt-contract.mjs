// Offline signed receipt envelope. No route, dispatch, key provisioning or live authorization.
// A signature authenticates a runner claim, not the external GitHub effect.
// Trusted caller supplies pinned issuer/audience/key and independently verifies effect.
import {verify,createPublicKey} from 'node:crypto';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const numeric=x=>typeof x==='string'&&/^[1-9][0-9]{0,19}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const fields=['version','bindingVersion','userId','workspaceId','taskId','stepId','runId','admissionRef','approvalRef','githubUserId','appId','installationId','repositoryId','action','baseRef','baseSha','patchDigest','actionDigest','receiptRef','outcome','draft','merged','parentSha','headSha','pullRequest','externalEffect'];
const envelopeFields=['version','issuer','audience','keyId','issuedAt','expiresAt','receipt','signature'];
function exact(o,keys){return o!==null&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));}
function validReceipt(r){
 return exact(r,fields)&&r.version===1&&r.bindingVersion===2&&
 ['userId','workspaceId','taskId','stepId','runId','admissionRef','approvalRef','receiptRef'].every(k=>id(r[k]))&&
 ['githubUserId','appId','installationId','repositoryId'].every(k=>numeric(r[k]))&&
 r.action==='forge.pull_request'&&r.baseRef==='refs/heads/main'&&sha(r.baseSha)&&digest(r.patchDigest)&&digest(r.actionDigest)&&
 ['draft_verified','not_started','partial','unknown'].includes(r.outcome)&&
 [r.draft,r.merged].every(x=>x===null||typeof x==='boolean')&&
 [r.parentSha,r.headSha].every(x=>x===null||sha(x))&&
 (r.pullRequest===null||Number.isSafeInteger(r.pullRequest)&&r.pullRequest>0)&&
 [null,'none_verified','unknown'].includes(r.externalEffect);
}
export function forgeReceiptSigningBytes(e){
 if(!exact(e,envelopeFields)||e.version!==1||![e.issuer,e.audience,e.keyId].every(id)||
 !Number.isSafeInteger(e.issuedAt)||e.issuedAt<0||!Number.isSafeInteger(e.expiresAt)||
 e.expiresAt<=e.issuedAt||e.expiresAt-e.issuedAt>120000||!validReceipt(e.receipt))throw Error('invalid_receipt_envelope');
 return Buffer.from(JSON.stringify(['bor-forge-receipt-v1',e.version,e.issuer,e.audience,e.keyId,e.issuedAt,e.expiresAt,fields.map(k=>e.receipt[k])]),'utf8');
}
export function authenticateForgeReceipt(envelope,{issuer,audience,keyId,publicKey,now}={}){
 try{
  const bytes=forgeReceiptSigningBytes(envelope);
  if(![issuer,audience,keyId].every(id)||envelope.issuer!==issuer||envelope.audience!==audience||envelope.keyId!==keyId||
     !Number.isSafeInteger(now)||now<envelope.issuedAt||now>=envelope.expiresAt||
     typeof envelope.signature!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(envelope.signature))return null;
  const signature=Buffer.from(envelope.signature,'base64url');
  if(signature.length!==64||signature.toString('base64url')!==envelope.signature)return null;
  const key=publicKey?.type==='public'?publicKey:createPublicKey(publicKey);
  if(key.asymmetricKeyType!=='ed25519'||!verify(null,bytes,key,signature))return null;
  // Immutable metadata only; replay protection remains the journal's responsibility.
  return Object.freeze(Object.fromEntries(fields.map(k=>[k,envelope.receipt[k]])));
 }catch{return null;}
}
